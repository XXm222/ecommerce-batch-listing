import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi } from '../src/types';
const call = async (name: string, value?: unknown) => {
  const response = await ipcRenderer.invoke(name, value);
  if (!response.ok) {
    const error = new Error(response.error);
    if (
      Array.isArray(response.imageIssues) &&
      response.imageIssues.length <= 120 &&
      response.imageIssues.every((s: unknown) => typeof s === 'string' && s.length <= 4000)
    )
      Object.assign(error, { imageIssues: response.imageIssues });
    throw error;
  }
  return response.data;
};
const api: DesktopApi = {
  collectionState: () => call('collection:state'),
  collectShop: (id) => call('collection:list', id),
  exportShopGoods: (ids) => call('collection:export', ids),
  saveShopGoodsToLibrary: (shopId, ids) => call('collection:library', { shopId, ids }),
  cancelCollection: () => call('collection:cancel'),
  showCollectionFile: () => call('collection:folder'),
  onCollectionChanged: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) =>
      listener(state);
    ipcRenderer.on('collection:changed', receive);
    return () => ipcRenderer.removeListener('collection:changed', receive);
  },
  onEnvNotice: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, report: Parameters<typeof listener>[0]) =>
      listener(report);
    ipcRenderer.on('env:notice', receive);
    return () => ipcRenderer.removeListener('env:notice', receive);
  },
  exportProduct: (product) => call('products:export', product),
  exportSavedProducts: (ids) => call('products:export-selection', ids),
  updateState: () => call('updates:state'),
  checkUpdate: () => call('updates:check'),
  downloadUpdate: () => call('updates:download'),
  cancelUpdate: () => call('updates:cancel'),
  installUpdate: () => call('updates:install'),
  openUpdateInstaller: () => call('updates:manual'),
  onUpdateChanged: (listener) => {
    const receive = (
      _event: Electron.IpcRendererEvent,
      state: import('../src/types').UpdateState,
    ) => listener(state);
    ipcRenderer.on('updates:changed', receive);
    return () => ipcRenderer.removeListener('updates:changed', receive);
  },
  browserConnection: () => call('browser:connection'),
  exportBrowserExtension: () => call('browser:export-extension'),
  copyBrowserExtensionPath: () => call('browser:copy-extension-path'),
  openBrowserGuide: () => call('browser:guide'),
  openBrowserHelp: () => call('browser:help'),
  copyBridgeAddress: () => call('browser:copy-address'),
  copyExtensionPage: (browser) => call('browser:copy-extension-page', browser),
  load: () => call('workspace:load'),
  importData: (kind) => call('products:import', kind),
  supplement: () => call('products:supplement'),
  saveProducts: (products) => call('products:save', products),
  saveShop: (input) => call('shops:save', input),
  removeShop: (id) => call('shops:remove', id),
  installTemplates: (productId) => call('shops:install-templates', productId),
  probeDouyinVisibleBrand: (shopId) => call('douyin:probe-visible-brand', { shopId }),
  checkEnvironment: () => call('env:check'),
  runSandboxTests: () => call('test:sandbox'),
  runLiveReadCheck: (shopId: string) => call('test:sandbox-live', shopId),
  runIdentityGuardCheck: (shopId: string) => call('test:sandbox-identity', shopId),
  runDraftLifecycleCheck: (shopId: string) => call('test:sandbox-draft', shopId),
  sandboxReportText: (report: unknown) => call('test:sandbox-report', report),
  openRepository: () => call('app:open-repository'),
  douyinAttributeSheet: (input) => call('douyin:attribute-sheet', input),
  previewDouyinCategoryMapping: (input) => call('douyin:preview-category-mapping', input),
  categories: (input) => call('categories:query', input),
  bindInstallTemplate: (productId, template) =>
    call('shops:bind-template', { productId, template }),
  loginShop: (input) => call('shops:login', input),
  onShopLoginChanged: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, result: Parameters<typeof listener>[0]) =>
      listener(result);
    ipcRenderer.on('shops:login-changed', receive);
    return () => ipcRenderer.removeListener('shops:login-changed', receive);
  },
  prepareTasks: (input) => call('tasks:prepare', input),
  runTasks: (ids) => call('tasks:run', ids),
  resumeTask: (id) => call('tasks:resume', id),
  restartTask: (id) => call('tasks:restart', id),
  confirmTaskShop: (id) => call('tasks:confirm-shop', id),
  updateTaskProduct: (id) => call('tasks:update-product', id),
  onTaskChanged: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, task: Parameters<typeof listener>[0]) =>
      listener(task);
    ipcRenderer.on('tasks:changed', receive);
    return () => ipcRenderer.removeListener('tasks:changed', receive);
  },
  stopTasks: () => call('tasks:stop'),
  openEvidence: (id) => call('tasks:evidence', id),
  downloadTemplate: (kind, platform) => call('template:download', { kind, platform }),
  showDataFolder: () => call('workspace:folder'),
  clearTaskRecords: (ids) => call('tasks:clear-records', ids),
  restoreTaskRecords: (ids) => call('tasks:restore-records', ids),
  agentConfig: () => call('agent:config'),
  saveAgentConfig: (input) => call('agent:save', input),
  testAgentConfig: (input) => call('agent:test', input),
  diagnoseTask: (input) => call('agent:diagnose', input),
  confirmAgentAction: (input) => call('agent:confirm', input),
};
contextBridge.exposeInMainWorld('desktop', api);
