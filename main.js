const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const { promises: fs } = require('fs');
const { randomUUID } = require('crypto');

const allowedExtensions = new Set(['.pdf', '.txt', '.doc', '.docx', '.md', '.js', '.py', '.java','.png',
'.jpg']);
const MAX_SCAN_FILES = 30;
const IGNORED_DIRS = new Set(['node_modules', '.git']);

const MAX_CONVERSATION_MESSAGES = 200;
const CONVERSATION_FOLDER_NAME = 'kimi-conversations';
let conversationDirectory = '';

const getConversationDirectory = () => {
  if (!conversationDirectory) {
    conversationDirectory = path.join(app.getPath('userData'), CONVERSATION_FOLDER_NAME);
  }
  return conversationDirectory;
};

const ensureConversationDirectory = async () => {
  const dir = getConversationDirectory();
  await fs.mkdir(dir, { recursive: true });
  return dir;
};

const getConversationFilePath = (conversationId) =>
  path.join(getConversationDirectory(), `${conversationId}.json`);

const normalizeConversation = (payload = {}) => ({
  id: payload.id || randomUUID(),
  title: payload.title || '未命名对话',
  createdAt: payload.createdAt || new Date().toISOString(),
  updatedAt: payload.updatedAt || new Date().toISOString(),
  messages: Array.isArray(payload.messages) ? payload.messages : []
});

const writeConversationFile = async (conversation) => {
  const dir = await ensureConversationDirectory();
  const normalized = normalizeConversation(conversation);
  normalized.messages = normalized.messages.slice(-MAX_CONVERSATION_MESSAGES);
  normalized.updatedAt = new Date().toISOString();
  await fs.writeFile(path.join(dir, `${normalized.id}.json`), JSON.stringify(normalized, null, 2), 'utf8');
  return normalized;
};

const readConversationFile = async (conversationId) => {
  const filePath = getConversationFilePath(conversationId);
  const buffer = await fs.readFile(filePath, 'utf8');
  return normalizeConversation(JSON.parse(buffer));
};

const listConversationSummaries = async () => {
  const dir = await ensureConversationDirectory();
  const files = await fs.readdir(dir).catch(() => []);
  const summaries = [];
  for (const fileName of files) {
    if (!fileName.endsWith('.json')) {
      continue;
    }
    const filePath = path.join(dir, fileName);
    try {
      const data = JSON.parse(await fs.readFile(filePath, 'utf8'));
      const normalized = normalizeConversation(data);
      summaries.push({
        id: normalized.id,
        title: normalized.title,
        createdAt: normalized.createdAt,
        updatedAt: normalized.updatedAt,
        messageCount: normalized.messages.length
      });
    } catch (error) {
      console.warn(`Failed to read conversation file ${fileName}`, error);
    }
  }
  summaries.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  return summaries;
};

const ensureConversationById = async (conversationId) => {
  if (!conversationId) {
    return null;
  }
  try {
    return await readConversationFile(conversationId);
  } catch {
    return null;
  }
};

const createConversationShell = async (title) => {
  const now = new Date();
  const conversation = {
    id: randomUUID(),
    title: (title && title.trim()) || `新对话 ${now.toLocaleString('zh-CN')}`,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    messages: []
  };
  return writeConversationFile(conversation);
};

const deleteConversationFile = async (conversationId) => {
  if (!conversationId) {
    return false;
  }
  const filePath = getConversationFilePath(conversationId);
  try {
    await fs.unlink(filePath);
    return true;
  } catch {
    return false;
  }
};

const loadStoreClass = async () => {
  const mod = await import('electron-store');
  return mod.default || mod;
};

const shouldIncludeFile = (fileName) => allowedExtensions.has(path.extname(fileName).toLowerCase());

const scanFolderRecursive = async (directoryPath, accumulator) => {
  if (accumulator.length >= MAX_SCAN_FILES) {
    return accumulator;
  }

  const dirents = await fs.readdir(directoryPath, { withFileTypes: true });

  for (const dirent of dirents) {
    if (accumulator.length >= MAX_SCAN_FILES) {
      break;
    }

    const fullPath = path.join(directoryPath, dirent.name);

    if (dirent.isDirectory()) {
      if (IGNORED_DIRS.has(dirent.name)) {
        continue;
      }
      await scanFolderRecursive(fullPath, accumulator);
    } else if (dirent.isFile()) {
      if (!shouldIncludeFile(dirent.name)) {
        continue;
      }
      const stat = await fs.stat(fullPath);
      accumulator.push({
        name: dirent.name,
        path: fullPath,
        size: stat.size
      });
    }
  }

  return accumulator;
};

const bootstrap = async () => {
  const Store = await loadStoreClass();

  const configStore = new Store({
    name: 'kimi-config',
    defaults: {
      apiKey: 'sk-kQ0IZItGYaPgSXB2a0SoGwKPOlweJSPkn2RW1vff86ulMiBV',
      history: [],
      activeConversationId: '',
      preferences: {
        theme: 'dark',
        language: 'zh-CN'
      },
      window: {
        width: 1000,
        height: 800
      }
    }
  });

  const getStoredHistory = () => configStore.get('history') || [];
  const persistHistory = (messages) => {
    const latest = messages.slice(-200);
    configStore.set('history', latest);
    return latest;
  };
  const appendHistory = (entries = []) => {
    if (!Array.isArray(entries) || entries.length === 0) {
      return getStoredHistory();
    }
    const merged = [...getStoredHistory(), ...entries];
    return persistHistory(merged);
  };

  const getActiveConversationId = () => configStore.get('activeConversationId');
  const setActiveConversationId = (conversationId) => {
    configStore.set('activeConversationId', conversationId || '');
    return conversationId || '';
  };

  const ensureConversationsReady = async () => {
    const summaries = await listConversationSummaries();
    if (summaries.length > 0) {
      return summaries;
    }
    const legacyHistory = getStoredHistory();
    if (legacyHistory.length > 0) {
      const migrated = await createConversationShell('历史对话');
      migrated.messages = legacyHistory;
      await writeConversationFile(migrated);
      configStore.set('history', []);
      return listConversationSummaries();
    }
    await createConversationShell();
    return listConversationSummaries();
  };

  const saveConversationMessages = async (conversationId, messages = [], title) => {
    let target = await ensureConversationById(conversationId);
    if (!target) {
      target = await createConversationShell(title);
    }
    if (typeof title === 'string' && title.trim()) {
      target.title = title.trim();
    }
    target.messages = Array.isArray(messages)
      ? messages.slice(-MAX_CONVERSATION_MESSAGES)
      : [];
    const saved = await writeConversationFile(target);
    setActiveConversationId(saved.id);
    return saved;
  };

  const loadConversationOrDefault = async (conversationId) => {
    const summaries = await ensureConversationsReady();
    let targetId = conversationId || getActiveConversationId();
    if (targetId) {
      const candidate = await ensureConversationById(targetId);
      if (candidate) {
        setActiveConversationId(candidate.id);
        return { conversation: candidate, summaries };
      }
    }
    const fallbackId = summaries[0]?.id;
    if (!fallbackId) {
      const created = await createConversationShell();
      const refreshedSummaries = await listConversationSummaries();
      setActiveConversationId(created.id);
      return { conversation: created, summaries: refreshedSummaries };
    }
    const fallbackConversation = await readConversationFile(fallbackId);
    setActiveConversationId(fallbackConversation.id);
    return { conversation: fallbackConversation, summaries };
  };

  const getUserConfig = () => configStore.store;
  const setUserConfig = (patch = {}) => {
    const current = getUserConfig();
    const next = {
      ...current,
      ...patch,
      preferences: {
        ...current.preferences,
        ...(patch.preferences || {})
      },
      window: {
        ...current.window,
        ...(patch.window || {})
      }
    };

    if (Array.isArray(patch.history)) {
      next.history = patch.history.slice(-200);
    }

    if (typeof patch.apiKey === 'string') {
      next.apiKey = patch.apiKey;
    }

    configStore.store = next;
    return next;
  };

  const createMainWindow = () => {
    const windowConfig = configStore.get('window');
    const mainWindow = new BrowserWindow({
      width: windowConfig.width || 1000,
      height: windowConfig.height || 800,
      title: 'kimi-local-chat',
      backgroundColor: '#0b0c10',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false
      }
    });

    mainWindow.loadFile(path.join(__dirname, 'src/renderer/index.html'));

    mainWindow.on('resized', () => {
      const [width, height] = mainWindow.getSize();
      configStore.set('window', { width, height });
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url);
      return { action: 'deny' };
    });

    mainWindow.webContents.on('will-navigate', (event, url) => {
      if (url !== mainWindow.webContents.getURL()) {
        event.preventDefault();
        shell.openExternal(url);
      }
    });

    if (process.env.NODE_ENV === 'development') {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }

    return mainWindow;
  };

  app.setAppUserModelId('kimi-local-chat');

  app.whenReady().then(() => {
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  ipcMain.handle('dialog:openDirectory', async () => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (!win) return null;
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      properties: ['openDirectory']
    });
    return canceled ? null : (filePaths?.[0] || null);
  });

  const handleConfigGet = (_event, payload) => {
    const key = typeof payload === 'string' ? payload : payload?.key;
    if (key) {
      return configStore.get(key);
    }
    return getUserConfig();
  };

  const handleConfigSet = (_event, payload) => {
    if (!payload) {
      return getUserConfig();
    }

    if (typeof payload.key === 'string') {
      configStore.set(payload.key, payload.value);
      return configStore.get(payload.key);
    }

    if (typeof payload === 'object') {
      return setUserConfig(payload);
    }

    return getUserConfig();
  };

  ipcMain.handle('config:get', handleConfigGet);
  ipcMain.handle('config:set', handleConfigSet);
  ipcMain.handle('kimi:getConfig', handleConfigGet);
  ipcMain.handle('kimi:updateConfig', handleConfigSet);

  ipcMain.handle('conversation:list', async () => {
    const summaries = await ensureConversationsReady();
    let activeId = getActiveConversationId();
    if (!activeId || !summaries.some((item) => item.id === activeId)) {
      activeId = summaries[0]?.id || null;
      if (activeId) {
        setActiveConversationId(activeId);
      }
    }
    return { conversations: summaries, activeId };
  });

  ipcMain.handle('conversation:load', async (_event, conversationId) => {
    const { conversation, summaries } = await loadConversationOrDefault(conversationId);
    return { conversation, conversations: summaries, activeId: conversation.id };
  });

  ipcMain.handle('conversation:save', async (_event, payload = {}) => {
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const saved = await saveConversationMessages(payload.conversationId, messages, payload.title);
    const summaries = await listConversationSummaries();
    return { conversation: saved, conversations: summaries, activeId: saved.id };
  });

  ipcMain.handle('conversation:create', async (_event, title) => {
    const conversation = await createConversationShell(title);
    setActiveConversationId(conversation.id);
    const summaries = await listConversationSummaries();
    return { conversation, conversations: summaries, activeId: conversation.id };
  });

  ipcMain.handle('conversation:delete', async (_event, conversationId) => {
    const removed = await deleteConversationFile(conversationId);
    let summaries = await listConversationSummaries();
    let activeId = getActiveConversationId();
    let conversation = null;

    if (summaries.length === 0) {
      conversation = await createConversationShell();
      setActiveConversationId(conversation.id);
      summaries = await listConversationSummaries();
      activeId = conversation.id;
    } else if (!activeId || !summaries.some((item) => item.id === activeId)) {
      conversation = await readConversationFile(summaries[0].id);
      setActiveConversationId(conversation.id);
      activeId = conversation.id;
    } else {
      conversation = await readConversationFile(activeId);
    }

    return { removed, conversations: summaries, activeId, conversation };
  });

  ipcMain.handle('conversation:rename', async (_event, payload = {}) => {
    const { conversationId, title } = payload;
    const target = await ensureConversationById(conversationId);
    if (!target) {
      return null;
    }
    if (typeof title === 'string' && title.trim()) {
      target.title = title.trim();
    }
    const saved = await writeConversationFile(target);
    const summaries = await listConversationSummaries();
    return { conversation: saved, conversations: summaries, activeId: saved.id };
  });

  ipcMain.handle('kimi:getHistory', async (_event, conversationId) => {
    const { conversation } = await loadConversationOrDefault(conversationId);
    return conversation?.messages || [];
  });
  ipcMain.handle('fs:readFileBuffer', async (_event, filePath) => {
    if (!filePath || typeof filePath !== 'string') {
      throw new Error('filePath is required');
    }
    const buffer = await fs.readFile(filePath);
    return buffer;
  });

  ipcMain.handle('fs:scanFolder', async (_event, folderPath) => {
    if (!folderPath || typeof folderPath !== 'string') {
      throw new Error('folderPath is required');
    }
    const normalized = path.resolve(folderPath);
    const stat = await fs.stat(normalized);
    if (!stat.isDirectory()) {
      throw new Error('folderPath must be a directory');
    }
    const files = await scanFolderRecursive(normalized, []);
    return files.slice(0, MAX_SCAN_FILES);
  });

  ipcMain.handle('kimi:prompt', async (_event, promptText) => {
    const cleaned = String(promptText || '').trim();
    if (!cleaned) {
      return {
        role: 'system',
        message: '请输入想要咨询的问题，我会尽力帮你。'
      };
    }

    appendHistory([{ role: 'user', message: cleaned }]);

    const reply = {
      role: 'assistant',
      message: `Kimi Local Chat 已收到：${cleaned}`
    };

    appendHistory([reply]);
    return reply;
  });
};

bootstrap().catch((error) => {
  console.error('Failed to launch kimi-local-chat:', error);
  app.quit();
});









