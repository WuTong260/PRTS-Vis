/**
 * Left Tactical Sidebar Controller: 文件 / 对话 / 任务
 * Features friendly unmounted workspace empty state, human-readable file sizes (B/KB/MB/GB),
 * and binary file visual differentiation.
 * @module js/ui/sidebarPanel
 */

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function initSidebar({
  onSelectFile,
  onSelectWorkspace,
  onSwitchSession,
  onCreateSession,
  onDeleteSession,
}) {
  const tabs = document.querySelectorAll('.sidebar-tab');
  const panes = document.querySelectorAll('.sidebar-pane');
  const fileListEl = document.getElementById('file-list');
  const workspaceNameEl = document.getElementById('sidebar-workspace-name');
  const sessionListEl = document.getElementById('session-list');
  const taskListEl = document.getElementById('task-list');
  const btnRefreshFiles = document.getElementById('btn-refresh-files');
  const btnSwitchWorkspace = document.getElementById('btn-switch-workspace');
  const btnNewSession = document.getElementById('btn-new-session');

  const uploadedFiles = [];

  // Tab switching
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      tabs.forEach((t) => t.classList.toggle('active', t === tab));
      panes.forEach((p) => p.classList.toggle('active', p.dataset.pane === target));
    });
  });

  async function refreshFiles(dirPath) {
    if (!fileListEl) return;
    fileListEl.innerHTML = '';

    // Show uploaded/dropped attachments at top
    for (const f of uploadedFiles) {
      const row = document.createElement('div');
      row.className = 'file-item is-uploaded';
      row.title = `点击重新审计已上传文件：${f.path || f.name}`;
      const nameSpan = document.createElement('span');
      nameSpan.className = 'file-name';
      nameSpan.innerHTML = `<svg class="ui-icon ui-icon-sm" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 7.2l-5.8 5.8a3.2 3.2 0 0 1-4.5-4.5l6.2-6.2a2 2 0 0 1 2.8 2.8L6 11.3a.9.9 0 0 1-1.3-1.3l5.2-5.2"/></svg>`;
      nameSpan.appendChild(document.createTextNode(f.name));
      const tag = document.createElement('span');
      tag.className = 'file-tag';
      tag.textContent = '已上传';
      row.appendChild(nameSpan);
      row.appendChild(tag);
      row.addEventListener('click', () => onSelectFile?.(f.path || f.name));
      fileListEl.appendChild(row);
    }

    if (!window.prtsAPI?.listWorkspaceFiles) return;
    const res = await window.prtsAPI.listWorkspaceFiles(dirPath);
    if (!res?.success) return;

    if (res.unmounted || !res.rootDir) {
      if (workspaceNameEl) {
        workspaceNameEl.textContent = '未选择项目目录';
        workspaceNameEl.title = '请点击按钮选择您要审计的项目目录';
      }
      const emptyBox = document.createElement('div');
      emptyBox.className = 'sidebar-empty-state';
      emptyBox.innerHTML = `
        <div class="empty-icon">
          <svg class="ui-icon ui-icon-lg" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>
          </svg>
        </div>
        <div class="empty-title">尚未打开项目</div>
        <p class="empty-desc">选择一个代码项目目录后，即可一键扫描依赖漏洞、排查密钥泄露或逐个审查源码。</p>
        <button type="button" class="tactical-btn primary empty-cta">选择项目文件夹</button>
      `;
      emptyBox.querySelector('.empty-cta')?.addEventListener('click', () => onSelectWorkspace?.());
      fileListEl.appendChild(emptyBox);
      return;
    }

    const folderName = res.rootDir.split(/[\\/]/).filter(Boolean).pop() || res.rootDir;
    if (workspaceNameEl) {
      workspaceNameEl.textContent = folderName;
      workspaceNameEl.title = res.rootDir;
    }

    if (!res.items || res.items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'task-item';
      empty.textContent = '当前目录为空';
      fileListEl.appendChild(empty);
      return;
    }

    for (const item of res.items) {
      const row = document.createElement('div');
      const classes = ['file-item'];
      if (item.isDir) classes.push('is-dir');
      if (item.isBinary) classes.push('is-binary');
      row.className = classes.join(' ');
      row.title = item.isDir
        ? `目录：${item.path}`
        : (item.isBinary ? `二进制文件：${item.path}` : `点击审计此文件：${item.path}`);

      const nameSpan = document.createElement('span');
      nameSpan.className = 'file-name';
      nameSpan.textContent = item.isDir ? `▸ ${item.name}/` : item.name;

      const tag = document.createElement('span');
      tag.className = 'file-tag';
      tag.textContent = item.isDir ? '目录' : formatFileSize(item.size);

      row.appendChild(nameSpan);
      row.appendChild(tag);
      if (!item.isDir && !item.isBinary) {
        row.addEventListener('click', () => onSelectFile?.(item.path));
      }
      fileListEl.appendChild(row);
    }
  }

  function addUploadedFile(fileInfo) {
    uploadedFiles.unshift(fileInfo);
    if (uploadedFiles.length > 20) uploadedFiles.pop();
    refreshFiles();
  }

  async function refreshSessions(activeSessionId) {
    if (!sessionListEl || !window.prtsAPI?.listSessions) return;
    const sessions = await window.prtsAPI.listSessions();
    sessionListEl.innerHTML = '';

    for (const s of sessions || []) {
      const row = document.createElement('div');
      row.className = `session-item ${s.id === activeSessionId ? 'active' : ''}`;

      const name = document.createElement('span');
      name.className = 'session-name';
      name.textContent = s.title || s.id;
      name.title = `${s.title}（${s.messageCount} 条消息）`;
      row.appendChild(name);

      if (s.id !== 'default') {
        const delBtn = document.createElement('button');
        delBtn.className = 'sidebar-mini-btn';
        delBtn.textContent = '×';
        delBtn.title = '删除会话';
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          onDeleteSession?.(s.id);
        });
        row.appendChild(delBtn);
      }

      row.addEventListener('click', () => onSwitchSession?.(s.id));
      sessionListEl.appendChild(row);
    }
  }

  async function refreshTasks(activeSessionId) {
    if (!taskListEl || !window.prtsAPI?.getSessionTodos) return;
    const todos = await window.prtsAPI.getSessionTodos(activeSessionId);
    taskListEl.innerHTML = '';

    if (!Array.isArray(todos) || todos.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'task-item';
      empty.textContent = '暂无进行中的审计任务清单';
      taskListEl.appendChild(empty);
      return;
    }

    for (const item of todos) {
      const row = document.createElement('div');
      row.className = `task-item ${item.status || 'pending'}`;
      const icon = item.status === 'completed' ? '✓' : (item.status === 'in_progress' ? '▶' : '○');
      row.textContent = `${icon} ${item.content}`;
      taskListEl.appendChild(row);
    }
  }

  btnRefreshFiles?.addEventListener('click', () => refreshFiles());
  btnSwitchWorkspace?.addEventListener('click', () => onSelectWorkspace?.());
  btnNewSession?.addEventListener('click', () => onCreateSession?.());

  return { refreshFiles, addUploadedFile, refreshSessions, refreshTasks };
}
