const $ = selector => document.querySelector(selector);
let token = localStorage.getItem("tb_token");
let me = JSON.parse(localStorage.getItem("tb_user") || "null");
let mode = "login", projects = [], users = [], activities = [], notifications = [], current = null, socket = null;
let globalQuery = "", projectQuery = "", notificationTimer = null;
const statuses = ["To Do", "In Progress", "Done"];
const apiHeaders = () => ({ "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) });

async function api(url, options = {}) {
  const response = await fetch(`/api${url}`, { ...options, headers: { ...apiHeaders(), ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}
function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function avatar(name = "?") { return escapeHtml(name.trim().split(/\s+/).slice(0, 2).map(part => part[0] || "").join("").toUpperCase()); }
function roleFor(project, userId) { return project?.members.find(entry => entry.userId === userId)?.role || "Member"; }
function isManager(project) { return project && (project.ownerId === me.id || ["Admin", "Project Manager"].includes(roleFor(project, me.id))); }
function isAdmin(project) { return project && (project.ownerId === me.id || roleFor(project, me.id) === "Admin"); }
function showAuth() {
  $("#authView").classList.remove("hidden");
  $("#appView").classList.add("hidden");
  $("#userArea").textContent = "";
}
function logout() {
  if (socket) socket.disconnect();
  localStorage.removeItem("tb_token");
  localStorage.removeItem("tb_user");
  token = null; me = null; current = null;
  showAuth();
}
function showApp() {
  $("#authView").classList.add("hidden");
  $("#appView").classList.remove("hidden");
  $("#userArea").textContent = "";
  $("#welcomeText").textContent = `Welcome back, ${me.name.split(" ")[0]}. Here’s your team's progress at a glance.`;
  $("#profileButton").innerHTML = `<span class="avatar">${avatar(me.name)}</span><span>${escapeHtml(me.name)}</span>`;
  loadWorkspace();
  connectSocket();
  if (!notificationTimer) notificationTimer = setInterval(async () => {
    if (!token || document.visibilityState !== "visible") return;
    try { notifications = await api("/notifications"); renderNotifications(); }
    catch (error) { showError(error.message); }
  }, 60000);
}

document.querySelectorAll(".tab").forEach(button => button.onclick = () => {
  mode = button.dataset.mode;
  document.querySelectorAll(".tab").forEach(tab => tab.classList.toggle("active", tab === button));
  $("#nameField").classList.toggle("hidden", mode !== "register");
  $("#authSubmit").textContent = mode === "login" ? "Log in" : "Create account";
  $("#authMessage").textContent = "";
});
$("#authForm").onsubmit = async event => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(event.target).entries());
  $("#authMessage").textContent = "Please wait…";
  try {
    const result = await api(mode === "login" ? "/login" : "/register", { method: "POST", body: JSON.stringify(body) });
    token = result.token; me = result.user;
    localStorage.setItem("tb_token", token);
    localStorage.setItem("tb_user", JSON.stringify(me));
    showApp();
  } catch (error) { $("#authMessage").textContent = error.message; }
};

async function loadWorkspace() {
  try {
    [projects, users, activities, notifications] = await Promise.all([
      api("/projects"), api("/users"), api("/activity"), api("/notifications")
    ]);
    renderDashboard();
    renderProjects();
    renderActivity();
    renderNotifications();
    if (current) {
      current = projects.find(project => project.id === current.id) || null;
      if (current) renderBoard();
      else closeProject();
    }
  } catch (error) {
    if (error.message.includes("log in")) logout();
    else showError(error.message);
  }
}
function showError(message) {
  let notice = $("#appNotice");
  if (!notice) {
    notice = document.createElement("div");
    notice.id = "appNotice";
    notice.className = "app-notice";
    $(".workspace").prepend(notice);
  }
  notice.textContent = message;
  setTimeout(() => notice.remove(), 6000);
}
function matchingTasks() { return projects.flatMap(project => project.tasks.map(task => ({ ...task, projectName: project.name, projectId: project.id }))); }
function renderDashboard() {
  const tasks = matchingTasks(), now = new Date();
  const overdue = tasks.filter(task => task.status !== "Done" && task.dueDate && new Date(`${task.dueDate}T23:59:59`) < now).length;
  const completed = tasks.filter(task => task.status === "Done").length;
  const stats = [
    ["Projects", projects.length, "▦", "stat-purple"],
    ["Total tasks", tasks.length, "✓", "stat-blue"],
    ["Completed", completed, "↗", "stat-green"],
    ["Pending", tasks.filter(task => task.status !== "Done").length, "◷", "stat-amber"],
    ["Overdue", overdue, "!", "stat-red"]
  ];
  $("#statsGrid").innerHTML = stats.map(([label, value, icon, tone]) => `<article class="stat-card ${tone}"><div class="stat-icon">${icon}</div><span>${label}</span><strong>${value}</strong><small>${label === "Overdue" ? "Needs attention" : "Across your workspace"}</small></article>`).join("");
  const visible = projects.filter(project => !globalQuery || `${project.name} ${project.description}`.toLowerCase().includes(globalQuery));
  $("#dashboardProjects").innerHTML = visible.slice(0, 4).map(projectCard).join("") || `<div class="empty">No projects match your search.</div>`;
  bindProjectCards("#dashboardProjects");
  $("#recentActivity").innerHTML = activities.slice(0, 5).map(activityRow).join("") || `<div class="empty">Activity updates will show here as your team works.</div>`;
}
function projectCard(project) {
  const taskCount = project.tasks.length, done = project.tasks.filter(task => task.status === "Done").length;
  const progress = taskCount ? Math.round(done / taskCount * 100) : 0;
  return `<article class="project-card" data-id="${escapeHtml(project.id)}"><div class="project-card-top"><div class="project-icon">▦</div><span class="project-arrow">↗</span></div><h3>${escapeHtml(project.name)}</h3><p>${escapeHtml(project.description || "No project description yet.")}</p><div class="progress-label"><span>Progress</span><strong>${progress}%</strong></div><div class="progress-track"><span style="width:${progress}%"></span></div><div class="project-meta">${taskCount} tasks <span>·</span> ${project.members.length} members</div></article>`;
}
function renderProjects() {
  const query = [projectQuery, globalQuery].filter(Boolean).join(" ");
  const shown = projects.filter(project => `${project.name} ${project.description}`.toLowerCase().includes(query));
  $("#projectResultCount").textContent = `${shown.length} project${shown.length === 1 ? "" : "s"}`;
  $("#projectList").innerHTML = shown.map(projectCard).join("") || `<div class="empty">No projects found. Create your first project to get started.</div>`;
  bindProjectCards("#projectList");
}
function bindProjectCards(selector) {
  document.querySelectorAll(`${selector} .project-card`).forEach(card => card.onclick = () => openProject(card.dataset.id));
}
function activityRow(item) {
  return `<article class="activity-row"><span class="activity-avatar">${avatar(item.userName)}</span><div><p><strong>${escapeHtml(item.userName)}</strong> ${escapeHtml(item.action)} <b>${escapeHtml(item.detail)}</b></p><small>${escapeHtml(projects.find(project => project.id === item.projectId)?.name || "Project")} · ${new Date(item.createdAt).toLocaleString()}</small></div></article>`;
}
function renderActivity() {
  $("#activityList").innerHTML = activities.map(activityRow).join("") || `<div class="empty">No activity yet. Your team's changes will appear here.</div>`;
  $("#recentActivity").innerHTML = activities.slice(0, 5).map(activityRow).join("") || `<div class="empty">Activity updates will show here as your team works.</div>`;
}
function openView(viewId) {
  current = null;
  $("#boardView").classList.add("hidden");
  document.querySelectorAll(".view-section").forEach(section => section.classList.toggle("hidden", section.id !== viewId));
  document.querySelectorAll(".nav-link").forEach(link => link.classList.toggle("active", link.dataset.view === viewId));
  $("#pageHeading").textContent = viewId === "dashboardView" ? "Overview" : viewId === "activitySection" ? "Activity" : "Projects";
  if (socket) socket.emit("project:leave");
}
document.querySelectorAll(".nav-link").forEach(button => button.onclick = () => openView(button.dataset.view));
document.querySelectorAll("[data-go]").forEach(button => button.onclick = () => openView(button.dataset.go));
$("#projectSearch").oninput = event => { projectQuery = event.target.value.trim().toLowerCase(); renderProjects(); };
$("#globalSearch").oninput = event => {
  globalQuery = event.target.value.trim().toLowerCase();
  renderDashboard(); renderProjects();
  if (current) renderBoard();
};

function openModal(title, html, submit, onReady) {
  $("#modalTitle").textContent = title;
  $("#modalForm").innerHTML = html;
  $("#modal").classList.remove("hidden");
  $("#modalForm").onsubmit = async event => {
    event.preventDefault();
    if (!submit) return;
    const data = Object.fromEntries(new FormData(event.target).entries());
    try { await submit(data, event.target); }
    catch (error) { showError(error.message); }
  };
  if (onReady) onReady();
}
function closeModal() { $("#modal").classList.add("hidden"); }
$("#closeModal").onclick = closeModal;
$("#modal").onclick = event => { if (event.target === $("#modal")) closeModal(); };

function newProject() {
  openModal("Create a project", `<div class="field"><label>Project name</label><input name="name" required maxlength="120" placeholder="Website redesign"></div><div class="field"><label>Description</label><textarea name="description" rows="3" maxlength="1000" placeholder="What is this project about?"></textarea></div><button class="primary full">Create project</button>`, async data => {
    await api("/projects", { method: "POST", body: JSON.stringify(data) });
    closeModal(); await loadWorkspace();
  });
}
$("#newProjectBtn").onclick = newProject;
$("#dashboardNewProject").onclick = newProject;
async function openProject(id) {
  try {
    current = projects.find(project => project.id === id);
    if (!current) return;
    document.querySelectorAll(".view-section").forEach(section => section.classList.add("hidden"));
    $("#boardView").classList.remove("hidden");
    $("#pageHeading").textContent = current.name;
    document.querySelectorAll(".nav-link").forEach(link => link.classList.toggle("active", link.dataset.view === "projectsSection"));
    renderBoard();
    if (socket) socket.emit("project:join", current.id);
    $("#boardView").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) { showError(error.message); }
}
function closeProject() { current = null; $("#boardView").classList.add("hidden"); openView("projectsSection"); }
$("#backBtn").onclick = closeProject;
function renderBoard() {
  if (!current) return;
  $("#boardTitle").textContent = current.name;
  $("#boardDescription").textContent = current.description;
  const members = current.members.map(entry => users.find(user => user.id === entry.userId)).filter(Boolean);
  $("#memberAvatars").innerHTML = members.map(user => `<button class="avatar member-avatar member-profile-button" data-member-profile="${escapeHtml(user.id)}" title="${escapeHtml(user.name)} · ${escapeHtml(roleFor(current, user.id))}">${avatar(user.name)}</button>`).join("");
  document.querySelectorAll("[data-member-profile]").forEach(button => button.onclick = () => showMemberProfile(button.dataset.memberProfile));
  $("#assigneeFilter").innerHTML = `<option value="">Anyone</option>${members.map(user => `<option value="${escapeHtml(user.id)}">${escapeHtml(user.name)}</option>`).join("")}`;
  const filterStatus = $("#statusFilter").value, filterPriority = $("#priorityFilter").value, filterAssignee = $("#assigneeFilter").value, filterDue = $("#dueFilter").value;
  const query = globalQuery;
  $("#columns").innerHTML = statuses.map(status => {
    const tasks = current.tasks.filter(task => {
      if (task.status !== status || (filterStatus && task.status !== filterStatus) || (filterPriority && task.priority !== filterPriority) || (filterAssignee && task.assigneeId !== filterAssignee)) return false;
      const assignee = users.find(user => user.id === task.assigneeId)?.name || "";
      if (query && !`${task.title} ${task.description} ${assignee} ${task.labels.join(" ")}`.toLowerCase().includes(query)) return false;
      const day = task.dueDate ? new Date(`${task.dueDate}T23:59:59`) : null;
      if (filterDue === "overdue" && (status === "Done" || !day || day >= new Date())) return false;
      if (filterDue === "week" && (!day || day < new Date() || day > new Date(Date.now() + 7 * 86400000))) return false;
      if (filterDue === "none" && task.dueDate) return false;
      return true;
    });
    return `<section class="column" data-status="${status}"><h3>${status}<span class="count">${tasks.length}</span></h3><div class="drop-zone" data-drop="${status}">${tasks.map(renderTask).join("") || `<div class="empty">Drop a task here</div>`}</div></section>`;
  }).join("");
  bindTaskActions();
}
function renderTask(task) {
  const assignee = users.find(user => user.id === task.assigneeId);
  const checked = task.checklist.filter(item => item.done).length;
  const dueClass = task.dueDate && task.status !== "Done" && new Date(`${task.dueDate}T23:59:59`) < new Date() ? "overdue" : "";
  const attachments = (task.attachments || []).filter(file => /^data:[^;]+;base64,/.test(file.data || "")).map(file => `<a href="${escapeHtml(file.data)}" download="${escapeHtml(file.name)}" class="attachment-link">↳ ${escapeHtml(file.name)}</a>`).join("");
  return `<article class="task-card" draggable="true" data-task-card="${escapeHtml(task.id)}"><div class="task-card-top"><span class="priority priority-${escapeHtml((task.priority || "Medium").toLowerCase())}">${escapeHtml(task.priority || "Medium")}</span><button class="task-menu" data-edit="${escapeHtml(task.id)}" aria-label="Edit task">•••</button></div><h4>${escapeHtml(task.title)}</h4><p>${escapeHtml(task.description || "No description")}</p>${task.labels?.length ? `<div class="labels">${task.labels.map(label => `<span>${escapeHtml(label)}</span>`).join("")}</div>` : ""}<div class="task-foot"><span class="assigned-avatar" title="${escapeHtml(assignee?.name || "Unassigned")}">${avatar(assignee?.name || "?")}</span><span class="assignee-name">${escapeHtml(assignee?.name || "Unassigned")}</span><span class="due-date ${dueClass}">${task.dueDate ? `◷ ${escapeHtml(task.dueDate)}` : ""}</span></div>${checked || task.checklist?.length ? `<div class="check-progress">☑ ${checked}/${task.checklist.length} checklist items</div>` : ""}${attachments}<div class="task-actions"><select data-task-status="${escapeHtml(task.id)}" aria-label="Change status">${statuses.map(name => `<option ${name === task.status ? "selected" : ""}>${name}</option>`).join("")}</select><button class="comment-btn" data-comment="${escapeHtml(task.id)}">Comments (${task.comments.length})</button></div></article>`;
}
function bindTaskActions() {
  document.querySelectorAll("[data-task-status]").forEach(select => select.onchange = async () => {
    try { await api(`/projects/${current.id}/tasks/${select.dataset.taskStatus}`, { method: "PATCH", body: JSON.stringify({ status: select.value }) }); await loadWorkspace(); }
    catch (error) { showError(error.message); }
  });
  document.querySelectorAll("[data-edit]").forEach(button => button.onclick = event => { event.stopPropagation(); editTask(button.dataset.edit); });
  document.querySelectorAll("[data-comment]").forEach(button => button.onclick = () => showComments(button.dataset.comment));
  document.querySelectorAll("[data-task-card]").forEach(card => {
    card.ondragstart = event => { event.dataTransfer.setData("text/plain", card.dataset.taskCard); card.classList.add("dragging"); };
    card.ondragend = () => card.classList.remove("dragging");
  });
  document.querySelectorAll("[data-drop]").forEach(zone => {
    zone.ondragover = event => { event.preventDefault(); zone.classList.add("drag-over"); };
    zone.ondragleave = () => zone.classList.remove("drag-over");
    zone.ondrop = async event => {
      event.preventDefault(); zone.classList.remove("drag-over");
      const taskId = event.dataTransfer.getData("text/plain"), task = current.tasks.find(item => item.id === taskId);
      if (!task || task.status === zone.dataset.drop) return;
      try { await api(`/projects/${current.id}/tasks/${taskId}`, { method: "PATCH", body: JSON.stringify({ status: zone.dataset.drop }) }); await loadWorkspace(); }
      catch (error) { showError(error.message); }
    };
  });
}
["statusFilter", "priorityFilter", "assigneeFilter", "dueFilter"].forEach(id => $(`#${id}`).onchange = renderBoard);

function taskForm(task = null) {
  const members = current.members.map(entry => users.find(user => user.id === entry.userId)).filter(Boolean);
  const assigneeOptions = members.map(user => `<option value="${escapeHtml(user.id)}" ${user.id === (task?.assigneeId || me.id) ? "selected" : ""}>${escapeHtml(user.name)}</option>`).join("");
  return `<div class="field"><label>Task title</label><input name="title" required maxlength="180" value="${escapeHtml(task?.title || "")}" placeholder="Prepare project presentation"></div><div class="field"><label>Description</label><textarea name="description" rows="3" maxlength="5000">${escapeHtml(task?.description || "")}</textarea></div><div class="form-grid"><div class="field"><label>Priority</label><select name="priority">${["High", "Medium", "Low"].map(priority => `<option ${priority === (task?.priority || "Medium") ? "selected" : ""}>${priority}</option>`).join("")}</select></div><div class="field"><label>Due date</label><input name="dueDate" type="date" value="${escapeHtml(task?.dueDate || "")}"></div></div><div class="field"><label>Assign to</label><select name="assigneeId">${assigneeOptions}</select></div><div class="field"><label>Labels <small>(comma separated)</small></label><input name="labels" value="${escapeHtml((task?.labels || []).join(", "))}" placeholder="Design, Website"></div><div class="field"><label>Checklist <small>(one item per line; prefix [x] for done)</small></label><textarea name="checklist" rows="3" placeholder="Write copy\\n[x] Review wireframes">${escapeHtml((task?.checklist || []).map(item => `${item.done ? "[x] " : ""}${item.text}`).join("\n"))}</textarea></div><div class="field"><label>Attach files <small>(up to 1.8 MB each)</small></label><input name="files" type="file" multiple><div class="existing-files">${(task?.attachments || []).map((file, index) => `<label><input type="checkbox" name="keepAttachment" value="${index}" checked> Keep ${escapeHtml(file.name)}</label>`).join("")}</div></div><div class="form-grid"><button class="primary">${task ? "Save changes" : "Create task"}</button>${task && isManager(current) ? `<button class="danger-button" type="button" id="deleteTaskBtn">Delete task</button>` : ""}</div>`;
}
async function editTask(taskId = null) {
  const task = current.tasks.find(item => item.id === taskId) || null;
  openModal(task ? "Edit task" : "Add a task", taskForm(task), async (values, form) => {
    const filesInput = form.querySelector('input[type="file"]');
    const attachments = task ? task.attachments.filter((file, index) => Array.from(form.querySelectorAll('[name="keepAttachment"]:checked')).some(input => Number(input.value) === index)) : [];
    for (const file of filesInput.files) {
      if (file.size > 1_800_000) throw new Error(`${file.name} is too large. Maximum file size is 1.8 MB.`);
      attachments.push({ name: file.name, type: file.type || "application/octet-stream", data: await fileToDataUrl(file) });
    }
    if (attachments.length > 5) throw new Error("A task can have up to 5 attachments.");
    const checklist = values.checklist.split(/\r?\n/).map(line => ({ text: line.replace(/^\s*\[x\]\s*/i, "").trim(), done: /^\s*\[x\]/i.test(line) })).filter(item => item.text);
    const body = { title: values.title, description: values.description, priority: values.priority, dueDate: values.dueDate, assigneeId: values.assigneeId, labels: values.labels.split(",").map(label => label.trim()).filter(Boolean), checklist, attachments };
    await api(`/projects/${current.id}/tasks${task ? `/${task.id}` : ""}`, { method: task ? "PATCH" : "POST", body: JSON.stringify(body) });
    closeModal(); await loadWorkspace();
  }, () => {
    const removeButton = $("#deleteTaskBtn");
    if (removeButton) removeButton.onclick = async () => {
      if (!window.confirm(`Delete "${task.title}"? This cannot be undone.`)) return;
      try { await api(`/projects/${current.id}/tasks/${task.id}`, { method: "DELETE" }); closeModal(); await loadWorkspace(); }
      catch (error) { showError(error.message); }
    };
  });
}
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}
function showMemberProfile(userId) {
  const user = users.find(entry => entry.id === userId);
  if (!user || !current) return;
  const canChangeRole = isAdmin(current) && user.id !== current.ownerId;
  const role = roleFor(current, user.id);
  const html = `<div class="profile-summary"><span class="avatar profile-avatar">${avatar(user.name)}</span><h3>${escapeHtml(user.name)}</h3><p>${escapeHtml(user.email)}</p></div><div class="profile-projects"><p><strong>Project role</strong><span>${escapeHtml(role)}</span></p>${canChangeRole ? `<div class="field"><label>Update role</label><select name="role">${["Admin", "Project Manager", "Member"].map(option => `<option ${option === role ? "selected" : ""}>${option}</option>`).join("")}</select></div><button class="primary full">Save role</button>` : ""}</div>`;
  openModal("Team member profile", html, canChangeRole ? async data => {
    await api(`/projects/${current.id}/members/${user.id}`, { method: "PATCH", body: JSON.stringify({ role: data.role }) });
    closeModal(); await loadWorkspace();
  } : null);
}
$("#newTaskBtn").onclick = () => editTask();

$("#addMemberBtn").onclick = () => {
  if (!isManager(current)) return showError("Only project admins can invite teammates.");
  openModal("Invite a teammate", `<div class="field"><label>Member email</label><input name="email" type="email" required placeholder="teammate@example.com"></div><div class="field"><label>Project role</label><select name="role"><option>Member</option><option>Project Manager</option><option>Admin</option></select></div><p class="muted">They need an account before you can add them.</p><button class="primary full">Send invite</button>`, async data => {
    await api(`/projects/${current.id}/members`, { method: "POST", body: JSON.stringify(data) });
    closeModal(); await loadWorkspace();
  });
};

function renderComments(task) {
  const roots = task.comments.filter(comment => !comment.parentId);
  const item = comment => `<div class="comment"><div class="comment-heading"><strong>${escapeHtml(comment.userName)}</strong><small>${new Date(comment.createdAt).toLocaleString()}</small></div><p>${escapeHtml(comment.text)}</p><button type="button" class="reply-link" data-reply="${escapeHtml(comment.id)}">Reply</button>${task.comments.filter(reply => reply.parentId === comment.id).map(reply => `<div class="comment reply-comment"><div class="comment-heading"><strong>${escapeHtml(reply.userName)}</strong><small>${new Date(reply.createdAt).toLocaleString()}</small></div><p>${escapeHtml(reply.text)}</p></div>`).join("")}</div>`;
  return roots.map(item).join("") || `<p class="muted">No comments yet.</p>`;
}
function showComments(taskId) {
  const task = current.tasks.find(item => item.id === taskId);
  if (!task) return;
  openModal(`Comments · ${task.title}`, `<div id="commentList">${renderComments(task)}</div><input type="hidden" name="parentId" value=""><div class="field"><label id="commentLabel">Add a comment</label><textarea name="text" required maxlength="2000" rows="3" placeholder="Share an update…"></textarea></div><button class="primary full">Post comment</button>`, async data => {
    await api(`/projects/${current.id}/tasks/${taskId}/comments`, { method: "POST", body: JSON.stringify(data) });
    await loadWorkspace(); showComments(taskId);
  }, () => {
    document.querySelectorAll("[data-reply]").forEach(button => button.onclick = () => {
      $("#modalForm [name=parentId]").value = button.dataset.reply;
      $("#commentLabel").textContent = "Write a reply";
      $("#modalForm [name=text]").focus();
    });
  });
}

$("#chatBtn").onclick = async () => {
  if (!current) return;
  try { const messages = await api(`/projects/${current.id}/chat`); showChat(messages); }
  catch (error) { showError(error.message); }
};
function showChat(messages) {
  openModal("Project team chat", `<div class="chat-list" id="chatList">${messages.map(chatRow).join("") || `<p class="muted">No messages yet. Start the conversation.</p>`}</div><div class="field"><label>Message</label><textarea name="text" required maxlength="2000" rows="2" placeholder="Message your project team…"></textarea></div><button class="primary full">Send message</button>`, async data => {
    await api(`/projects/${current.id}/chat`, { method: "POST", body: JSON.stringify(data) });
    const updated = await api(`/projects/${current.id}/chat`); showChat(updated);
  }, () => { $("#chatList").scrollTop = $("#chatList").scrollHeight; });
}
function chatRow(message) { return `<div class="chat-message"><span class="activity-avatar">${avatar(message.userName)}</span><div><div class="comment-heading"><strong>${escapeHtml(message.userName)}</strong><small>${new Date(message.createdAt).toLocaleTimeString()}</small></div><p>${escapeHtml(message.text)}</p></div></div>`; }

$("#profileButton").onclick = () => openModal("Your profile", `<div class="profile-summary"><span class="avatar profile-avatar">${avatar(me.name)}</span><h3>${escapeHtml(me.name)}</h3><p>${escapeHtml(me.email)}</p></div><div class="profile-projects"><h3>Project access</h3>${projects.map(project => `<p><strong>${escapeHtml(project.name)}</strong><span>${escapeHtml(roleFor(project, me.id))}</span></p>`).join("") || `<p class="muted">No projects yet.</p>`}</div>`, null);

$("#notificationBtn").onclick = () => $("#notificationPanel").classList.toggle("hidden");
document.addEventListener("click", event => {
  if (!event.target.closest(".notification-wrap")) $("#notificationPanel").classList.add("hidden");
});
function renderNotifications() {
  const unread = notifications.filter(notification => !notification.read).length;
  $("#notificationCount").textContent = unread > 99 ? "99+" : String(unread);
  $("#notificationCount").classList.toggle("hidden", unread === 0);
  $("#notificationPanel").innerHTML = `<div class="notification-header"><strong>Notifications</strong><button class="text-button" id="markReadBtn">Mark all read</button></div>${notifications.slice(0, 20).map(item => `<div class="notification-item ${item.read ? "" : "unread"}"><span class="notification-dot"></span><p>${escapeHtml(item.message)}</p><small>${new Date(item.createdAt).toLocaleString()}</small></div>`).join("") || `<div class="empty">You're all caught up.</div>`}`;
  $("#markReadBtn").onclick = async () => {
    try { await api("/notifications/read", { method: "PATCH", body: "{}" }); await loadWorkspace(); }
    catch (error) { showError(error.message); }
  };
}

function connectSocket() {
  if (socket) socket.disconnect();
  socket = window.io({ auth: { token }, transports: ["websocket"] });
  socket.on("connect", () => { $("#connectionLabel").textContent = "Connected"; if (current) socket.emit("project:join", current.id); });
  socket.on("disconnect", () => { $("#connectionLabel").textContent = "Offline"; });
  socket.on("project:update", async event => {
    if (current && current.id === event.projectId && event.type === "chat-message" && !$("#modal").classList.contains("hidden") && $("#modalTitle").textContent === "Project team chat" && event.message) {
      $("#chatList").insertAdjacentHTML("beforeend", chatRow(event.message));
      $("#chatList").scrollTop = $("#chatList").scrollHeight;
    } else if (current && current.id === event.projectId && event.type === "comment-added" && !$("#modal").classList.contains("hidden") && $("#modalTitle").textContent.startsWith("Comments")) {
      showComments(event.taskId);
    }
    await loadWorkspace();
  });
  socket.on("notification:new", async notification => {
    notifications.unshift(notification); renderNotifications();
  });
  socket.on("presence:update", people => {
    if (!current) return;
    $("#onlineMembers").textContent = people.length ? `${people.length} online: ${people.map(person => person.name).join(", ")}` : "";
  });
  socket.on("connect_error", () => { $("#connectionLabel").textContent = "Reconnecting"; });
}

$("#themeToggle").onclick = () => {
  const dark = document.body.classList.toggle("dark-mode");
  localStorage.setItem("tb_theme", dark ? "dark" : "light");
  $("#themeToggle").textContent = dark ? "☀" : "☾";
};
if (localStorage.getItem("tb_theme") === "dark") {
  document.body.classList.add("dark-mode");
  $("#themeToggle").textContent = "☀";
}
if (token && me) showApp(); else showAuth();
