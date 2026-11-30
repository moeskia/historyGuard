import { findFirstMatchingRule } from './lib/rules.js';
import {
  STORAGE_KEY,
  addRule,
  clearAllRules,
  deleteRule,
  importRules,
  normalizeState,
  recordCleanupSuccess,
  recordCleanupSuccesses,
  resetStats,
  rolloverTodayStats,
  setAllRulesEnabled,
  setCleanHistoryOnAdd,
  setGlobalEnabled,
  toggleRule,
  updateRule,
  updateSettings
} from './lib/state.js';
const ICON_PATHS = {
  default: {
    16: 'icons/icon16.png',
    32: 'icons/icon32.png',
    48: 'icons/icon48.png'
  },
  matched: {
    16: 'icons/icon16-green.png',
    32: 'icons/icon32-green.png',
    48: 'icons/icon48-green.png'
  },
  disabled: {
    16: 'icons/icon16-gray.png',
    32: 'icons/icon32-gray.png',
    48: 'icons/icon48-gray.png'
  }
};
const ICONS_SYNCED_KEY = 'iconsSynced';
export function createBackgroundController({ chromeApi, now = () => new Date() }) {
  let cachedState = null;
  let lastError = null;
  let lastErrorCode = null;
  let lastErrorParams = null;
  let queue = Promise.resolve();
  const iconUpdates = new Map();

  function setLastError(error, code = null, params = null) {
    lastError = error;
    lastErrorCode = code;
    lastErrorParams = params;
  }

  function clearLastError() {
    lastError = null;
    lastErrorCode = null;
    lastErrorParams = null;
  }

  function lastErrorFields() {
    return { lastError, lastErrorCode, lastErrorParams };
  }

  const NO_ERROR_FIELDS = { lastError: null, lastErrorCode: null, lastErrorParams: null };
  function enqueue(task) {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  }

  async function loadState() {
    const currentNow = now();
    if (!cachedState) {
      const stored = await chromeApi.storage.local.get(STORAGE_KEY);
      cachedState = normalizeState(stored?.[STORAGE_KEY], currentNow);
      return cachedState;
    }

    const rolled = rolloverTodayStats(cachedState, currentNow);
    if (rolled !== cachedState) {
      cachedState = rolled;
      await saveState(cachedState);
    }
    return cachedState;
  }

  async function saveState(nextState) {
    await chromeApi.storage.local.set({ [STORAGE_KEY]: nextState });
    cachedState = nextState;
  }

  function resolveIconPathForUrl(state, url) {
    if (!state.enabled) {
      return ICON_PATHS.disabled;
    }
    if (typeof url === 'string' && findFirstMatchingRule(state.rules, url)) {
      return ICON_PATHS.matched;
    }
    return ICON_PATHS.default;
  }

  function callChromeApi(target, method, ...args) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ret;
      try {
        ret = target[method](...args, (result) => {
          if (settled) {
            return;
          }
          settled = true;
          const err = chromeApi.runtime?.lastError;
          if (err) {
            reject(new Error(err.message || String(err)));
            return;
          }
          resolve(result);
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          reject(err);
        }
        return;
      }

      if (ret && typeof ret.then === 'function') {
        ret.then(
          (result) => {
            if (settled) {
              return;
            }
            settled = true;
            void chromeApi.runtime?.lastError;
            resolve(result);
          },
          (err) => {
            if (settled) {
              return;
            }
            settled = true;
            void chromeApi.runtime?.lastError;
            reject(err);
          }
        );
      }
    });
  }

  function setIconPath(tabId, path) {
    const previous = iconUpdates.get(tabId);
    if (previous?.path === path) {
      return previous.promise;
    }

    const update = { path, promise: null };
    // 同一标签页串行设置，避免旧请求覆盖新的图标状态。
    update.promise = (previous?.promise || Promise.resolve())
      .then(async () => {
        if (iconUpdates.get(tabId) !== update) {
          return;
        }
        const details = typeof tabId === 'number' ? { tabId, path } : { path };
        await callChromeApi(chromeApi.action, 'setIcon', details);
      })
      .then(
        () => true,
        () => {
          if (iconUpdates.get(tabId) === update) {
            iconUpdates.delete(tabId);
          }
          return false;
        }
      );
    iconUpdates.set(tabId, update);
    return update.promise;
  }

  async function setTabIcon(state, tab) {
    if (typeof chromeApi.action?.setIcon !== 'function' || typeof tab?.id !== 'number' || tab.id < 0) {
      return;
    }
    return setIconPath(tab.id, resolveIconPathForUrl(state, tab.url));
  }

  // 返回 false 表示有图标未能设置，供会话级同步判断是否需要下次重试
  async function refreshAllTabIcons(state) {
    if (typeof chromeApi.action?.setIcon !== 'function') {
      return true;
    }
    const defaultPath = state.enabled ? ICON_PATHS.default : ICON_PATHS.disabled;
    const defaultOk = await setIconPath(undefined, defaultPath);
    if (typeof chromeApi.tabs?.query !== 'function') {
      return defaultOk;
    }
    try {
      const tabs = await callChromeApi(chromeApi.tabs, 'query', {});
      const results = await Promise.all((tabs || []).map((tab) => setTabIcon(state, tab)));
      return defaultOk && !results.includes(false);
    } catch {
      return false;
    }
  }

  async function refreshTabIcon(tab) {
    if (!tab || typeof tab.id !== 'number' || tab.id < 0) {
      return;
    }
    const state = await enqueue(() => loadState());
    await setTabIcon(state, tab);
  }

  async function refreshTabIconById(tabId) {
    if (typeof tabId !== 'number' || tabId < 0 || typeof chromeApi.tabs?.get !== 'function') {
      return;
    }
    try {
      const tab = await callChromeApi(chromeApi.tabs, 'get', tabId);
      await refreshTabIcon(tab);
    } catch {
      // 标签页不存在或已关闭
    }
  }
  async function cleanExistingHistoryForRules(initialState, rulesToMatch) {
    if (!initialState.enabled || typeof chromeApi.history?.search !== 'function') {
      return { state: initialState, cleanedExistingCount: 0, errorFields: NO_ERROR_FIELDS };
    }

    let items;
    try {
      items = await chromeApi.history.search({ text: '', startTime: 0, maxResults: 0 });
    } catch (err) {
      if (err?.message) {
        setLastError(
          `扫描历史记录失败：${err.message}`,
          'errScanHistoryFailedDetail',
          { detail: err.message }
        );
      } else {
        setLastError('扫描历史记录失败', 'errScanHistoryFailed');
      }
      return { state: initialState, cleanedExistingCount: 0, errorFields: lastErrorFields() };
    }

    const matchedByUrl = new Map();
    for (const item of items || []) {
      if (item && typeof item.url === 'string' && !matchedByUrl.has(item.url)) {
        const matchedRule = findFirstMatchingRule(rulesToMatch, item.url);
        if (matchedRule) {
          matchedByUrl.set(item.url, matchedRule);
        }
      }
    }

    const entries = matchedByUrl.entries();
    const successes = [];
    // 只返回本次清理产生的错误，避免把之前无关的粘滞错误当作本次失败
    let errorFields = NO_ERROR_FIELDS;
    async function deleteMatches() {
      for (const [url, matchedRule] of entries) {
        try {
          await chromeApi.history.deleteUrl({ url });
          successes.push({ ruleId: matchedRule.id, at: new Date(now()) });
        } catch (err) {
          if (err?.message) {
            setLastError(
              `删除历史记录失败：${err.message}`,
              'errDeleteHistoryFailedDetail',
              { detail: err.message }
            );
          } else {
            setLastError('删除历史记录失败', 'errDeleteHistoryFailed');
          }
          errorFields = lastErrorFields();
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, matchedByUrl.size) }, () => deleteMatches()));
    // 与实时删除一致：整批全部成功时清除之前的粘滞错误
    if (successes.length > 0 && errorFields === NO_ERROR_FIELDS) {
      clearLastError();
    }

    return {
      state: recordCleanupSuccesses(initialState, successes),
      cleanedExistingCount: successes.length,
      errorFields
    };
  }
  async function handleVisited(historyItem) {
    if (!historyItem || typeof historyItem.url !== 'string') {
      return { matched: false, skipped: 'invalid' };
    }

    return enqueue(async () => {
      const state = await loadState();
      if (!state.enabled) {
        return { matched: false, skipped: 'disabled' };
      }

      const matchedRule = findFirstMatchingRule(state.rules, historyItem.url);
      if (!matchedRule) {
        return { matched: false };
      }

      try {
        await chromeApi.history.deleteUrl({ url: historyItem.url });
      } catch (err) {
        if (err?.message) {
          setLastError(
            `删除历史记录失败：${err.message}`,
            'errDeleteHistoryFailedDetail',
            { detail: err.message }
          );
        } else {
          setLastError('删除历史记录失败', 'errDeleteHistoryFailed');
        }
        return {
          matched: true,
          deleted: false,
          error: lastError,
          errorCode: lastErrorCode,
          errorParams: lastErrorParams
        };
      }

      const nextState = recordCleanupSuccess(state, matchedRule.id, now());
      await saveState(nextState);
      clearLastError();
      return { matched: true, deleted: true, ruleId: matchedRule.id };
    });
  }

  async function handleMessage(message) {
    if (!message || typeof message.type !== 'string') {
      return { ok: false, error: '无效的消息格式', errorCode: 'errInvalidMessage' };
    }

    return enqueue(async () => {
      const state = await loadState();

      switch (message.type) {
        case 'getState': {
          return { ok: true, state, ...lastErrorFields() };
        }
        case 'setGlobalEnabled': {
          const nextState = setGlobalEnabled(state, message.enabled);
          await saveState(nextState);
          await refreshAllTabIcons(nextState);
          return { ok: true, state: nextState, ...lastErrorFields() };
        }
        case 'setCleanHistoryOnAdd': {
          const nextState = setCleanHistoryOnAdd(state, message.enabled);
          await saveState(nextState);
          return { ok: true, state: nextState, ...lastErrorFields() };
        }
        case 'updateSettings': {
          const nextState = updateSettings(state, message.settings);
          await saveState(nextState);
          return { ok: true, state: nextState, ...lastErrorFields() };
        }
        case 'setAllRulesEnabled': {
          const nextState = setAllRulesEnabled(state, message.enabled);
          await saveState(nextState);
          await refreshAllTabIcons(nextState);
          return { ok: true, state: nextState, ...lastErrorFields() };
        }
        case 'clearAllRules': {
          const nextState = clearAllRules(state);
          await saveState(nextState);
          await refreshAllTabIcons(nextState);
          return { ok: true, state: nextState, ...lastErrorFields() };
        }
        case 'importRules': {
          const res = importRules(state, message.items, now());
          if (!res.ok) {
            return res;
          }
          const enabledAdded = res.addedRules.filter((rule) => rule.enabled);
          const cleaned =
            res.state.cleanHistoryOnAdd && enabledAdded.length > 0
              ? await cleanExistingHistoryForRules(res.state, enabledAdded)
              : { state: res.state, cleanedExistingCount: 0, errorFields: NO_ERROR_FIELDS };
          await saveState(cleaned.state);
          await refreshAllTabIcons(cleaned.state);
          return {
            ok: true,
            state: cleaned.state,
            addedCount: res.addedCount,
            skippedDuplicate: res.skippedDuplicate,
            skippedInvalid: res.skippedInvalid,
            cleanedExistingCount: cleaned.cleanedExistingCount,
            ...cleaned.errorFields
          };
        }
        case 'addRule': {
          const res = addRule(state, message.pattern, now());
          if (!res.ok) {
            return res;
          }
          const shouldCleanExisting =
            typeof message.cleanExisting === 'boolean'
              ? message.cleanExisting
              : res.state.cleanHistoryOnAdd;
          const cleaned = shouldCleanExisting
            ? await cleanExistingHistoryForRules(res.state, [res.rule])
            : { state: res.state, cleanedExistingCount: 0, errorFields: NO_ERROR_FIELDS };
          await saveState(cleaned.state);
          await refreshAllTabIcons(cleaned.state);
          const updatedRule = cleaned.state.rules.find((r) => r.id === res.rule.id) || res.rule;
          return {
            ok: true,
            state: cleaned.state,
            rule: updatedRule,
            cleanedExistingCount: cleaned.cleanedExistingCount,
            ...cleaned.errorFields
          };
        }
        case 'updateRule': {
          const res = updateRule(state, message.id, message.pattern);
          if (!res.ok) {
            return res;
          }
          await saveState(res.state);
          await refreshAllTabIcons(res.state);
          return { ok: true, state: res.state, rule: res.rule, ...lastErrorFields() };
        }
        case 'toggleRule': {
          const res = toggleRule(state, message.id, message.enabled);
          if (!res.ok) {
            return res;
          }
          await saveState(res.state);
          await refreshAllTabIcons(res.state);
          return { ok: true, state: res.state, ...lastErrorFields() };
        }
        case 'deleteRule': {
          const res = deleteRule(state, message.id);
          if (!res.ok) {
            return res;
          }
          await saveState(res.state);
          await refreshAllTabIcons(res.state);
          return { ok: true, state: res.state, ...lastErrorFields() };
        }
        case 'resetStats': {
          const nextState = resetStats(state, now());
          await saveState(nextState);
          clearLastError();
          return { ok: true, state: nextState, ...lastErrorFields() };
        }
        case 'clearError': {
          clearLastError();
          return { ok: true, state, ...lastErrorFields() };
        }
        default:
          return {
            ok: false,
            error: `未知操作：${message.type}`,
            errorCode: 'errUnknownAction',
            errorParams: { action: message.type }
          };
      }
    });
  }

  function syncAllIcons() {
    return enqueue(async () => {
      const state = await loadState();
      return refreshAllTabIcons(state);
    });
  }

  // 标签页图标状态保存在浏览器进程中，SW 重启不会丢失；storage.session 在浏览器重启、
  // 扩展禁用/重载/更新时清空，借此只在图标可能失效时全量同步，避免每次唤醒都重设所有标签页。
  async function syncIconsOncePerSession() {
    const session = chromeApi.storage.session;
    if (typeof session?.get !== 'function') {
      await syncAllIcons();
      return;
    }
    try {
      const stored = await session.get(ICONS_SYNCED_KEY);
      if (stored?.[ICONS_SYNCED_KEY]) {
        return;
      }
    } catch {
      // 读取失败时按未同步处理
    }
    if (await syncAllIcons()) {
      await session.set({ [ICONS_SYNCED_KEY]: true }).catch(() => {});
    }
  }

  function register() {
    chromeApi.history.onVisited.addListener((historyItem) => {
      void handleVisited(historyItem);
    });

    chromeApi.tabs?.onActivated?.addListener((activeInfo) => {
      if (activeInfo && typeof activeInfo.tabId === 'number') {
        void refreshTabIconById(activeInfo.tabId);
      }
    });

    chromeApi.tabs?.onUpdated?.addListener((_tabId, changeInfo, tab) => {
      if (changeInfo?.url || changeInfo?.status === 'loading' || changeInfo?.status === 'complete') {
        void refreshTabIcon(tab);
      }
    });

    chromeApi.tabs?.onRemoved?.addListener((tabId) => {
      iconUpdates.delete(tabId);
    });

    chromeApi.runtime?.onStartup?.addListener(() => {
      void syncAllIcons();
    });

    chromeApi.runtime?.onInstalled?.addListener(() => {
      void syncAllIcons();
    });

    chromeApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      handleMessage(message)
        .then((res) => sendResponse(res))
        .catch((err) => {
          sendResponse({
            ok: false,
            error: err?.message || '后台处理失败',
            errorCode: err?.message ? undefined : 'errBackgroundFailed'
          });
        });
      return true;
    });

    void syncIconsOncePerSession().catch(() => {});
  }

  return {
    register,
    handleVisited,
    handleMessage,
    refreshTabIcon,
    refreshTabIconById,
    syncAllIcons
  };
}

if (typeof chrome !== 'undefined' && chrome.history && chrome.storage && chrome.runtime) {
  const controller = createBackgroundController({ chromeApi: chrome });
  controller.register();
}
