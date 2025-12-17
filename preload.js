const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);
const callWithOptionalKey = (channel, key) => {
  if (typeof key === 'string' && key.length) {
    return invoke(channel, { key });
  }
  return invoke(channel);
};

const api = {
  // Conversational helpers
  sendPrompt: async (promptText) => invoke('kimi:prompt', promptText),
  getHistory: async (conversationId) => invoke('kimi:getHistory', conversationId),

  // Config helpers with key-based access
  getConfig: async (key) => callWithOptionalKey('config:get', key),
  setConfig: async (key, value) => {
    if (typeof key === 'string') {
      return invoke('config:set', { key, value });
    }
    return invoke('config:set', key);
  },

  // Native dialogs / filesystem shortcuts
  selectFolder: async () => invoke('dialog:openDirectory'),
  scanFolder: async (folderPath) => invoke('fs:scanFolder', folderPath),
  readFileBuffer: async (filePath) => invoke('fs:readFileBuffer', filePath),

  // Conversation helpers
  listConversations: async () => invoke('conversation:list'),
  loadConversation: async (conversationId) => invoke('conversation:load', conversationId),
  saveConversation: async (payload) => invoke('conversation:save', payload),
  createConversation: async (title) => invoke('conversation:create', title),
  deleteConversation: async (conversationId) => invoke('conversation:delete', conversationId),
  renameConversation: async (payload) => invoke('conversation:rename', payload),

  // Mapping for every IPC handler (for advanced usages)
  dialogOpenDirectory: async () => invoke('dialog:openDirectory'),
  configGet: async (payload) => invoke('config:get', payload),
  configSet: async (payload) => invoke('config:set', payload),
  kimiGetConfig: async (payload) => invoke('kimi:getConfig', payload),
  kimiUpdateConfig: async (payload) => invoke('kimi:updateConfig', payload),
  kimiGetHistory: async () => invoke('kimi:getHistory'),
  fsReadFileBuffer: async (filePath) => invoke('fs:readFileBuffer', filePath),
  fsScanFolder: async (folderPath) => invoke('fs:scanFolder', folderPath),
  kimiPrompt: async (promptText) => invoke('kimi:prompt', promptText)
};

contextBridge.exposeInMainWorld('api', api);




