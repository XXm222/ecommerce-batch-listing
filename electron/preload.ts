import { contextBridge, ipcRenderer, webUtils } from 'electron';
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
  bitbrowserList: (apiUrl?: string) => call('bitbrowser:list', apiUrl),
  bitbrowserGetConfig: () => call('bitbrowser:get-config'),
  bitbrowserSaveConfig: (apiUrl: string) => call('bitbrowser:save-config', apiUrl),
  bitbrowserOpen: (profileId: string, apiUrl?: string) =>
    call('bitbrowser:open', { profileId, apiUrl }),
  bindShopBrowser: (input) => call('shops:bind-browser', input),
  concurrencyGet: () => call('concurrency:get'),
  concurrencySet: (maxConcurrentShops: number) => call('concurrency:set', maxConcurrentShops),
  repairBrowserConnection: () => call('browser:repair'),
  exportBrowserExtension: () => call('browser:export-extension'),
  copyBrowserExtensionPath: () => call('browser:copy-extension-path'),
  openBrowserGuide: () => call('browser:guide'),
  openBrowserHelp: () => call('browser:help'),
  copyBridgeAddress: () => call('browser:copy-address'),
  copyExtensionPage: (browser) => call('browser:copy-extension-page', browser),
  load: () => call('workspace:load'),
  importData: (kind) => call('products:import', kind),
  importDroppedFiles: (files) => {
    const paths = Array.from(files || [])
      .map((file) => {
        try {
          return webUtils.getPathForFile(file);
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    return call('products:import-paths', paths);
  },
  supplement: () => call('products:supplement'),
  saveProducts: (products) => call('products:save', products),
  removeProducts: (ids) => call('products:remove', ids),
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
  stopTasks: (shopId?: string) => call('tasks:stop', shopId),
  openEvidence: (id) => call('tasks:evidence', id),
  downloadTemplate: (kind, platform) => call('template:download', { kind, platform }),
  showDataFolder: () => call('workspace:folder'),
  clearTaskRecords: (ids) => call('tasks:clear-records', ids),
  restoreTaskRecords: (ids) => call('tasks:restore-records', ids),
  agentConfig: () => call('agent:config'),
  saveAgentConfig: (input) => call('agent:save', input),
  testAgentConfig: (input) => call('agent:test', input),
  probeAgentModels: (input) => call('agent:probeModels', input),
  categoryRecipesList: () => call('categoryRecipes:list'),
  categoryRecipeDetail: (input) => call('categoryRecipes:detail', input),
  categoryRecipeSetStatus: (input) => call('categoryRecipes:setStatus', input),
  categoryRecipeDelete: (input) => call('categoryRecipes:delete', input),
  categoryRecipeExport: (input) => call('categoryRecipes:export', input),
  categoryRecipeImport: () => call('categoryRecipes:import'),
  diagnoseTask: (input) => call('agent:diagnose', input),
  confirmAgentAction: (input) => call('agent:confirm', input),
  mcpStatus: () => call('mcp:status'),
  mcpUpdate: (input) => call('mcp:update', input),
  mcpCopyConfig: () => call('mcp:copy-config'),
  mcpCopyPrompt: () => call('mcp:copy-prompt'),
  aiImageConfigGet: () => call('aiImage:configGet'),
  aiImageConfigSave: (input) => call('aiImage:configSave', input),
  aiImageConfigDelete: (id) => call('aiImage:configDelete', id),
  aiImageConfigSetActive: (id) => call('aiImage:configSetActive', id),
  aiImageConfigTest: (input) => call('aiImage:configTest', input),
  aiImageConfigProbeModels: (input) => call('aiImage:configProbeModels', input),
  categoryListProfiles: (filter) => call('category:listProfiles', filter),
  categoryDeleteProfile: (id) => call('category:deleteProfile', id),
  categoryProbeAndAdapt: (input) => call('category:probeAndAdapt', input),
  categoryExportTemplate: (profileId) => call('category:exportTemplate', profileId),
  diagnosticConfigGet: () => call('diagnostic:configGet'),
  diagnosticConfigSave: (input) => call('diagnostic:configSave', input),
  diagnosticBuild: (input) => call('diagnostic:build', input),
  diagnosticExport: (bundle) => call('diagnostic:export', bundle),
  diagnosticUpload: (input) => call('diagnostic:upload', input),
  copilotChat: (input) => call('copilot:chat', input),
  copilotCreateAndStartTask: (input) => call('copilot:createAndStartTask', input),
  copilotPickFolder: () => call('copilot:pickFolder'),
  copilotResolveDroppedPaths: (files) => {
    const paths = Array.from(files || [])
      .map((file) => {
        try {
          return webUtils.getPathForFile(file);
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    return call('copilot:resolveDroppedPaths', paths);
  },
  aiImagePickRefImages: () => call('aiImage:pickRefImages'),
  aiImageImportRefPaths: (files) => {
    const paths = Array.from(files || [])
      .map((file) => {
        try {
          return webUtils.getPathForFile(file);
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    return call('aiImage:importRefPaths', paths);
  },
  aiImagePickLocalResult: () => call('aiImage:pickLocalResult'),
  aiImageGenerateTitles: (input) => call('aiImage:generateTitles', input),
  aiImagePlanSlots: (input) => call('aiImage:planSlots', input),
  aiImageGenerateSlot: (input) => call('aiImage:generateSlot', input),
  aiImageDistillStyle: (input) => call('aiImage:distillStyle', input),
  aiImageDistillProductSuite: (input) => call('aiImage:distillProductSuite', input),
  aiImageCancel: () => call('aiImage:cancel'),
  aiImageCommitProduct: (input) => call('aiImage:commitProduct', input),
  onWorkspaceChanged: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, ws: Parameters<typeof listener>[0]) =>
      listener(ws);
    ipcRenderer.on('workspace:changed', receive);
    return () => ipcRenderer.removeListener('workspace:changed', receive);
  },
};
contextBridge.exposeInMainWorld('desktop', api);
