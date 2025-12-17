(function () {
  'use strict';

  // 配置 Moonshot API 地址
  const API_BASE_URL = 'https://api.moonshot.cn/v1';

  // --- 全局变量 ---
  let chatPanel, composer, promptInput, statusPill, apiKeyInput, configStatus;
  let uploadProgress, uploadProgressFill, newConversationButton, saveKeyButton, selectFolderButton;

  // --- 状态管理 (核心) ---
  const state = {
    apiKey: '',
    fullFileContext: '', // 当前上传文件的上下文 (为了简单，暂时全局共享，你也可以改为绑定到 session)
    
    sessions: [],         // 所有会话列表
    activeSessionId: null // 当前选中的会话 ID
  };

  // 生成唯一 ID
  const generateId = () => Date.now().toString(36) + Math.random().toString(36).substr(2);

  // --- DOM 绑定 ---
  const bindDomElements = () => {
    chatPanel = document.getElementById('chat-panel');
    composer = document.getElementById('composer');
    promptInput = document.getElementById('prompt');
    statusPill = document.getElementById('status-pill');
    apiKeyInput = document.getElementById('api-key');
    configStatus = document.getElementById('config-status');
    uploadProgress = document.getElementById('upload-progress');
    uploadProgressFill = uploadProgress?.querySelector('.fill') || null;
    
    // 侧边栏按钮
    newConversationButton = document.querySelector('.new-chat-btn') || document.querySelector('.sidebar button');
    
    // 底部 API 区域
    saveKeyButton = document.getElementById('btn-save-key');
    
    // 顶部工具栏
    selectFolderButton = document.getElementById('btn-select-folder');
  };

  // --- API 桥接 ---
  const noop = async () => undefined;
  const apiBridge = window.api || {};
  const api = {
    // 这里利用我们在 main.js 改好的通用配置接口
    getConfig: apiBridge.getConfig || noop,
    setConfig: apiBridge.setConfig || noop,
    selectFolder: apiBridge.selectFolder || noop,
    scanFolder: apiBridge.scanFolder || (async () => []),
    readFileBuffer: apiBridge.readFileBuffer || noop
  };

  // --- 工具函数 ---
  const escapeHtml = (str) => String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const renderMarkdown = (rawText = '') => {
    if (!rawText) return '';
    if (window.marked?.parse) {
      try {
        // 允许换行和 GFM
        return window.marked.parse(rawText, { breaks: true, gfm: true });
      } catch (e) {
        console.error('Markdown parse error', e);
      }
    }
    return escapeHtml(rawText);
  };

  // 简单的打字机效果
  const typeText = async (element, text, speed = 15) => {
    // 简单起见，打字时先不渲染 Markdown，或者你可以选择逐字追加 HTML
    // 这里采用：先打纯文本，打完后渲染 Markdown (防止标签闭合问题)
    // 如果想体验更好，可以只对 Assistant 的最后一条消息打字
    
    // 方案：直接一次性渲染 Markdown (为了稳定性，先取消逐字打印 HTML 的复杂逻辑)
    // 如果你非常想要逐字效果，可以使用 Typewriter 库
    // 这里为了代码稳健，我们模拟一个“快速出现”的效果
    element.innerHTML = renderMarkdown(text);
    
    // 如果是新消息，可以加一个小光标动画，这里先简化
  };

  // --- 会话管理逻辑 (CRUD) ---

  const getCurrentSession = () => {
    return state.sessions.find(s => s.id === state.activeSessionId);
  };

  const createSession = async () => {
    const newSession = {
      id: generateId(),
      title: '新对话',
      messages: [],
      updatedAt: Date.now()
    };
    state.sessions.unshift(newSession); // 加到开头
    state.activeSessionId = newSession.id;
    await persistSessions();
    return newSession;
  };

  const deleteSession = async (sessionId, event) => {
    if (event) event.stopPropagation(); // 防止触发点击切换
    
    const index = state.sessions.findIndex(s => s.id === sessionId);
    if (index === -1) return;

    const isCurrent = state.activeSessionId === sessionId;
    state.sessions.splice(index, 1);

    // 如果删的是当前会话
    if (isCurrent) {
      if (state.sessions.length > 0) {
        state.activeSessionId = state.sessions[0].id;
      } else {
        await createSession(); // 删光了，自动建一个新的
      }
    }
    
    await persistSessions();
    renderSidebar();
    renderHistory();
  };

  const switchSession = (sessionId) => {
    if (state.activeSessionId === sessionId) return;
    state.activeSessionId = sessionId;
    renderSidebar();
    renderHistory();
  };

  const persistSessions = async () => {
    try {
      // 按时间倒序
      state.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
      // 保存到 main.js 的 chatStore (key: chatSessions)
      await api.setConfig({ chatSessions: state.sessions });
    } catch (e) {
      console.error('保存会话失败', e);
    }
  };

  // --- 渲染逻辑 ---

  const renderSidebar = () => {
    const listContainer = document.querySelector('.conversation-list');
    if (!listContainer) return;
    listContainer.innerHTML = '';

    state.sessions.forEach(session => {
      const isActive = session.id === state.activeSessionId;
      const el = document.createElement('div');
      el.className = `conversation-item ${isActive ? 'active' : ''}`;
      
      el.innerHTML = `
        <span class="title">${escapeHtml(session.title)}</span>
        <span class="delete-btn" title="删除">×</span>
      `;
      
      // 切换事件
      el.addEventListener('click', () => switchSession(session.id));
      
      // 删除事件
      const delBtn = el.querySelector('.delete-btn');
      if (delBtn) {
        delBtn.addEventListener('click', (e) => deleteSession(session.id, e));
      }

      listContainer.appendChild(el);
    });
  };

  const welcomeMessage = '你好，我是 Kimi。点击选择文件夹，模型将加载你文件夹里的所有word文件至知识库，回答将按照知识库里的内容回答';

  const appendMessage = (entry, animate = false) => {
    const { role, message } = entry;
    if (!message) return;

    const wrapper = document.createElement('div');
    wrapper.className = `message ${role}`;

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = role === 'user' ? 'U' : 'K';

    const bubble = document.createElement('div');
    bubble.className = 'bubble';

    wrapper.appendChild(avatar);
    wrapper.appendChild(bubble);
    chatPanel.appendChild(wrapper);

    if (role === 'assistant' && animate) {
      // 打字机效果
      bubble.classList.add('typing-cursor'); // CSS里的光标
      let i = 0;
      // 简易打字机逻辑：每30ms出一个字
      const interval = setInterval(() => {
        bubble.textContent += message.charAt(i);
        i++;
        chatPanel.scrollTo({ top: chatPanel.scrollHeight, behavior: 'auto' });
        if (i >= message.length) {
          clearInterval(interval);
          bubble.classList.remove('typing-cursor');
          // 打完字后再渲染 Markdown，防止渲染过程中出现 broken HTML
          bubble.innerHTML = renderMarkdown(message);
        }
      }, 20);
    } else {
      // 直接渲染
      bubble.innerHTML = renderMarkdown(message);
    }

    setTimeout(() => {
      chatPanel.scrollTo({ top: chatPanel.scrollHeight, behavior: 'smooth' });
    }, 100);
  };

  const renderHistory = () => {
    chatPanel.innerHTML = '';
    const current = getCurrentSession();
    
    if (!current || current.messages.length === 0) {
      // 显示欢迎语
      appendMessage({ role: 'assistant', message: welcomeMessage }, true);
      return;
    }

    current.messages.forEach(msg => {
      // 历史记录不需要动画
      appendMessage(msg, false);
    });
  };

  // --- Kimi API 交互 ---

  const chooseModel = (messages) => {
    const len = JSON.stringify(messages).length;
    return len > 6000 ? 'moonshot-v1-32k' : 'moonshot-v1-8k';
  };

  const buildMessages = (userText, historyMessages) => {
    const messages = [];
    // 1. 系统/文件上下文
    const context = (state.fullFileContext || '').trim();
    const systemPrompt = context
      ? `你是 Kimi。以下是用户上传的文件内容作为背景知识：\n${context}`
      : '你是 Kimi，一个乐于助人的 AI 助手。';
    
    messages.push({ role: 'system', content: systemPrompt });

    // 2. 携带最近几轮对话 (防止 Token 爆炸)
    const MAX_HISTORY = 10;
    const recent = historyMessages.slice(-MAX_HISTORY);
    recent.forEach(m => {
      messages.push({ role: m.role, content: m.message });
    });

    // 3. 当前问题
    messages.push({ role: 'user', content: userText });
    return messages;
  };

  // 核心：处理发送
  const handleSendMessage = async () => {
    const text = promptInput.value.trim();
    if (!text) return;
    
    const session = getCurrentSession();
    if (!session) return;

    // 1. UI 立即显示用户消息
    const userMsg = { role: 'user', message: text };
    appendMessage(userMsg, false);
    promptInput.value = '';
    
    // 2. 更新数据
    session.messages.push(userMsg);
    session.updatedAt = Date.now();
    
    // 自动标题：如果是第一条消息，更新标题
    if (session.messages.length === 1) {
      session.title = text.length > 12 ? text.substring(0, 12) + '...' : text;
      renderSidebar();
    }
    
    // 先保存一下用户的问题
    await persistSessions();

    // 3. 准备状态
    statusPill.textContent = 'Thinking...';
    const submitBtn = composer.querySelector('button');
    if (submitBtn) submitBtn.disabled = true;

    try {
      // 检查 Key
      if (!state.apiKey) throw new Error('请先在左下角配置 API Key');

      // 4. 调用 API
      const messages = buildMessages(text, session.messages.slice(0, -1)); // 排除刚才push进去的最后一条，因为 buildMessages 会加
      
      const payload = {
        model: chooseModel(messages),
        messages: messages,
        temperature: 0.3
      };

      const res = await fetch(`${API_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${state.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error?.message || res.statusText);
      }

      const data = await res.json();
      const reply = data.choices?.[0]?.message?.content || '';

      // 5. 显示 AI 回复
      const aiMsg = { role: 'assistant', message: reply };
      session.messages.push(aiMsg);
      appendMessage(aiMsg, true); // 开启打字动画

      await persistSessions();

    } catch (err) {
      console.error(err);
      appendMessage({ role: 'system', message: `出错啦：${err.message}` }, false);
    } finally {
      statusPill.textContent = 'Idle';
      if (submitBtn) submitBtn.disabled = false;
      promptInput.focus();
    }
  };

  // --- 文件处理 (保留你原有的逻辑) ---
  // 这里简化展示，逻辑核心是 read -> upload -> extract -> append to state.fullFileContext
  
  const showUploadProgress = (percent) => {
    if (!uploadProgressFill) return;
    uploadProgress.style.opacity = 1;
    uploadProgressFill.style.width = `${percent}%`;
    if (percent >= 100) setTimeout(() => uploadProgress.style.opacity = 0, 1000);
  };

  // 简单的文件上传服务封装
  const FileService = {
    async uploadAndExtract(fileObj) {
      // 1. Read
      const buffer = await api.readFileBuffer(fileObj.path);
      const blob = new Blob([buffer]); // Electron buffer to blob
      
      // 2. Upload
      const fd = new FormData();
      fd.append('purpose', 'file-extract');
      fd.append('file', blob, fileObj.name);
      
      const upRes = await fetch(`${API_BASE_URL}/files`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${state.apiKey}` },
        body: fd
      });
      const upData = await upRes.json();
      if (!upData.id) throw new Error('Upload failed');
      
      // 3. Content
      const cRes = await fetch(`${API_BASE_URL}/files/${upData.id}/content`, {
        headers: { 'Authorization': `Bearer ${state.apiKey}` }
      });
      const cData = await cRes.json();
      return cData.content || '';
    }
  };

  const handleSelectFolder = async () => {
    if (!state.apiKey) {
      configStatus.textContent = '请先配置 API Key';
      return;
    }
    const path = await api.selectFolder();
    if (!path) return;

    configStatus.textContent = '扫描文件中...';
    const files = await api.scanFolder(path);
    
    if (files.length === 0) {
      configStatus.textContent = '文件夹为空';
      return;
    }

    state.fullFileContext = ''; // 重置上下文
    let processed = 0;
    
    for (const file of files) {
      try {
        configStatus.textContent = `正在读取 ${file.name}...`;
        const content = await FileService.uploadAndExtract(file);
        state.fullFileContext += `\n=== FILE: ${file.name} ===\n${content}\n`;
      } catch (e) {
        console.error(e);
      }
      processed++;
      showUploadProgress((processed / files.length) * 100);
    }
    
    configStatus.textContent = `已加载 ${processed} 个文件`;
    await api.setConfig('fullFileContext', state.fullFileContext);
    
    // 提示用户
    appendMessage({ role: 'system', message: `已成功读取 ${processed} 个文件内容到知识库。` });
  };

  // --- 初始化 ---
  const bootstrap = async () => {
    bindDomElements();

    // 1. 加载配置
    const [key, ctx, storedSessions] = await Promise.all([
      api.getConfig('apiKey'),
      api.getConfig('fullFileContext'),
      api.getConfig('chatSessions')
    ]);

    state.apiKey = key || '';
    state.fullFileContext = ctx || '';
    
    if (apiKeyInput) apiKeyInput.value = state.apiKey;
    if (state.apiKey) {
      saveKeyButton.textContent = '✓';
      saveKeyButton.style.color = '#4ade80';
    }

    // 2. 加载会话列表
    if (Array.isArray(storedSessions) && storedSessions.length > 0) {
      state.sessions = storedSessions;
      state.activeSessionId = state.sessions[0].id;
    } else {
      await createSession(); // 初始化一个空会话
    }

    // 3. 渲染
    renderSidebar();
    renderHistory();

    // 4. 事件绑定
    composer.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSendMessage();
    });
    
    promptInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSendMessage();
      }
    });

    if (newConversationButton) {
      newConversationButton.addEventListener('click', async () => {
        await createSession();
        renderSidebar();
        renderHistory();
      });
    }

    if (saveKeyButton) {
      // 既支持点击，也支持失焦保存
      const saveKey = async () => {
        const val = apiKeyInput.value.trim();
        if (val) {
          state.apiKey = val;
          await api.setConfig('apiKey', val);
          saveKeyButton.style.color = '#4ade80';
          setTimeout(() => saveKeyButton.style.color = '', 2000);
        }
      };
      saveKeyButton.addEventListener('click', saveKey);
      apiKeyInput.addEventListener('blur', saveKey);
    }
    
    if (selectFolderButton) {
      selectFolderButton.addEventListener('click', handleSelectFolder);
    }
  };

  // 启动
  bootstrap();

})();