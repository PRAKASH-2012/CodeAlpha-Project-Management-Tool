require("dotenv").config();
const express = require("express");
const fs = require("fs");
const http = require("http");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const { createAdapter } = require("@socket.io/mongo-adapter");
const models = require("./models");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = Number(process.env.PORT) || 3000;
const SECRET = process.env.JWT_SECRET || "change-this-secret-before-deployment";
const DB_FILE = process.env.DATA_FILE || path.join(__dirname, "data.json");
const STATUS = ["To Do", "In Progress", "Done"];
const PRIORITIES = ["High", "Medium", "Low"];
const ROLES = ["Admin", "Project Manager", "Member"];
let mongoReady = false;
let storageReady = Promise.resolve();

app.use(express.json({ limit: "5mb" }));
app.use((req, res, next) => {
  if (req.body !== undefined && (req.body === null || Array.isArray(req.body) || typeof req.body !== "object"))
    return fail(res, 400, "Request body must be a JSON object.");
  next();
});
app.use(express.static(path.join(__dirname, "public")));
app.use((req, res, next) => {
  storageReady.then(() => next()).catch(next);
});

function makeId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function asPlain(doc) { const { _id, __v, ...data } = doc; return { ...data, id: _id }; }
function normalizedMembers(project) {
  const entries = Array.isArray(project.members) ? project.members : [];
  return entries.map(member => typeof member === "string"
    ? { userId: member, role: member === project.ownerId ? "Admin" : "Member" }
    : { userId: member.userId || member.id, role: ROLES.includes(member.role) ? member.role : "Member" })
    .filter(member => member.userId);
}
function normalizeLegacy(source) {
  const db = { users: source.users || [], projects: [], notifications: source.notifications || [], activities: source.activities || [], chats: source.chats || [] };
  for (const oldProject of source.projects || []) {
    const project = { ...oldProject, members: normalizedMembers(oldProject), tasks: [] };
    for (const oldTask of oldProject.tasks || []) {
      const task = { ...oldTask, projectId: oldProject.id, priority: oldTask.priority || "Medium", labels: oldTask.labels || [], checklist: oldTask.checklist || [], attachments: oldTask.attachments || [] };
      task.comments = (oldTask.comments || []).map(comment => ({ ...comment, projectId: oldProject.id, taskId: oldTask.id, parentId: comment.parentId || "" }));
      project.tasks.push(task);
    }
    db.projects.push(project);
  }
  return db;
}
function readLegacy() {
  if (!fs.existsSync(DB_FILE)) return normalizeLegacy({});
  return normalizeLegacy(JSON.parse(fs.readFileSync(DB_FILE, "utf8")));
}
function saveJson(db) {
  const out = { ...db, projects: db.projects.map(project => ({ ...project, members: project.members.map(member => ({ ...member })), tasks: project.tasks.map(task => ({ ...task })) })) };
  fs.writeFileSync(DB_FILE, JSON.stringify(out, null, 2));
}
async function writeCollection(Model, docs) {
  const ids = [];
  for (const doc of docs) {
    const { id, ...data } = doc;
    ids.push(id);
    await Model.replaceOne({ _id: id }, { _id: id, ...data }, { upsert: true, runValidators: true });
  }
  await Model.deleteMany(ids.length ? { _id: { $nin: ids } } : {});
}
async function loadMongo() {
  const [users, projects, tasks, comments, notifications, activities, chats] = await Promise.all([
    models.User.find().lean(), models.Project.find().lean(), models.Task.find().lean(),
    models.Comment.find().lean(), models.Notification.find().lean(), models.Activity.find().lean(), models.ChatMessage.find().lean()
  ]);
  const projectRows = projects.map(asPlain);
  for (const project of projectRows) {
    project.members = normalizedMembers(project);
    project.tasks = tasks.filter(task => task.projectId === project.id).map(asPlain);
    for (const task of project.tasks) task.comments = comments.filter(comment => comment.taskId === task.id).map(asPlain);
  }
  return {
    users: users.map(asPlain), projects: projectRows,
    notifications: notifications.map(asPlain), activities: activities.map(asPlain), chats: chats.map(asPlain)
  };
}
async function saveMongo(db) {
  const tasks = [], comments = [];
  const projects = db.projects.map(project => {
    for (const task of project.tasks) {
      const { comments: taskComments = [], ...taskData } = task;
      tasks.push(taskData);
      comments.push(...taskComments);
    }
    const { tasks: ignored, ...projectData } = project;
    return projectData;
  });
  await writeCollection(models.User, db.users);
  await writeCollection(models.Project, projects);
  await writeCollection(models.Task, tasks);
  await writeCollection(models.Comment, comments);
  await writeCollection(models.Notification, db.notifications);
  await writeCollection(models.Activity, db.activities);
  await writeCollection(models.ChatMessage, db.chats);
}
async function load() { return mongoReady ? loadMongo() : readLegacy(); }
async function save(db) {
  if (mongoReady) await saveMongo(db);
  else saveJson(db);
}
function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  try { req.user = jwt.verify(token, SECRET); next(); }
  catch { res.status(401).json({ error: "Please log in again." }); }
}
function member(project, userId) { return project && project.members.find(item => item.userId === userId); }
function canManage(project, userId) {
  const role = member(project, userId)?.role;
  return project?.ownerId === userId || role === "Admin" || role === "Project Manager";
}
function canAdminister(project, userId) {
  const role = member(project, userId)?.role;
  return project?.ownerId === userId || role === "Admin";
}
function validDateOnly(value) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function getProject(db, id, userId) { return db.projects.find(project => project.id === id && member(project, userId)); }
function fail(res, status, message) { return res.status(status).json({ error: message }); }
function activity(db, project, user, action, detail, taskId = "") {
  const record = { id: makeId(), projectId: project.id, taskId, userId: user.id, userName: user.name, action, detail, createdAt: new Date().toISOString() };
  db.activities.push(record);
  return record;
}
function notify(db, userId, projectId, message, type) {
  if (!userId) return null;
  const record = { id: makeId(), userId, projectId, message, type, read: false, createdAt: new Date().toISOString() };
  db.notifications.push(record);
  io.to(`user:${userId}`).emit("notification:new", record);
  return record;
}
function broadcast(projectId, type, payload = {}) {
  io.to(`project:${projectId}`).emit("project:update", { projectId, type, ...payload });
}
function publicProject(project) {
  return { ...project, members: project.members.map(memberEntry => ({ ...memberEntry })) };
}

app.post("/api/register", async (req, res, next) => {
  try {
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (name.length < 1 || name.length > 80 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 6 || password.length > 128)
      return fail(res, 400, "Enter a name, valid email and a password between 6 and 128 characters.");
    const db = await load();
    if (db.users.some(user => user.email === email)) return fail(res, 409, "Email already registered.");
    const user = { id: makeId(), name, email, password: await bcrypt.hash(password, 10), createdAt: new Date().toISOString() };
    db.users.push(user);
    await save(db);
    const token = jwt.sign({ id: user.id, name: user.name, email: user.email }, SECRET, { expiresIn: "7d" });
    res.status(201).json({ token, user: { id: user.id, name: user.name, email: user.email } });
  } catch (error) { next(error); }
});
app.post("/api/login", async (req, res, next) => {
  try {
    const db = await load(), email = String(req.body.email || "").trim().toLowerCase();
    const user = db.users.find(entry => entry.email === email);
    if (!user || !await bcrypt.compare(String(req.body.password || ""), user.password)) return fail(res, 401, "Invalid email or password.");
    const token = jwt.sign({ id: user.id, name: user.name, email: user.email }, SECRET, { expiresIn: "7d" });
    res.json({ token, user: { id: user.id, name: user.name, email: user.email } });
  } catch (error) { next(error); }
});
app.get("/api/users", auth, async (req, res, next) => {
  try {
    const db = await load();
    res.json(db.users.map(({ id, name, email }) => ({ id, name, email })));
  } catch (error) { next(error); }
});
app.get("/api/projects", auth, async (req, res, next) => {
  try { const db = await load(); res.json(db.projects.filter(project => member(project, req.user.id)).map(publicProject)); }
  catch (error) { next(error); }
});
app.post("/api/projects", auth, async (req, res, next) => {
  try {
    const name = String(req.body.name || "").trim();
    if (!name || name.length > 120) return fail(res, 400, "Project name is required and must be 120 characters or fewer.");
    const db = await load();
    const project = { id: makeId(), name, description: String(req.body.description || "").trim().slice(0, 1000), ownerId: req.user.id, members: [{ userId: req.user.id, role: "Admin" }], tasks: [], createdAt: new Date().toISOString() };
    db.projects.push(project);
    activity(db, project, req.user, "created the project", project.name);
    await save(db);
    res.status(201).json(publicProject(project));
  } catch (error) { next(error); }
});
app.post("/api/projects/:id/members", auth, async (req, res, next) => {
  try {
    const db = await load(), project = db.projects.find(item => item.id === req.params.id);
    if (!project || !canAdminister(project, req.user.id)) return fail(res, 403, "Only project admins can invite members.");
    if (req.body.role !== undefined && !ROLES.includes(req.body.role)) return fail(res, 400, "Choose a valid project role.");
    const email = String(req.body.email || "").trim().toLowerCase(), role = req.body.role || "Member";
    const user = db.users.find(item => item.email === email);
    if (!user) return fail(res, 404, "No user found with that email. Ask them to register first.");
    if (!member(project, user.id)) project.members.push({ userId: user.id, role });
    activity(db, project, req.user, "invited a teammate", user.name);
    notify(db, user.id, project.id, `${req.user.name} added you to ${project.name}.`, "invitation");
    await save(db);
    broadcast(project.id, "member-added", { userId: user.id });
    res.json({ message: `${user.name} added to the project.` });
  } catch (error) { next(error); }
});
app.patch("/api/projects/:id/members/:userId", auth, async (req, res, next) => {
  try {
    const db = await load(), project = db.projects.find(item => item.id === req.params.id);
    if (!project || !canAdminister(project, req.user.id)) return fail(res, 403, "Only project admins can change member roles.");
    if (!ROLES.includes(req.body.role) || req.params.userId === project.ownerId) return fail(res, 400, "Choose a valid role. The project owner's role cannot be changed.");
    const entry = member(project, req.params.userId);
    if (!entry) return fail(res, 404, "Project member not found.");
    entry.role = req.body.role;
    const user = db.users.find(item => item.id === entry.userId);
    activity(db, project, req.user, "updated a team role", `${user?.name || "Member"} is now ${entry.role}`);
    await save(db);
    broadcast(project.id, "member-role");
    res.json({ message: "Member role updated." });
  } catch (error) { next(error); }
});
app.post("/api/projects/:id/tasks", auth, async (req, res, next) => {
  try {
    const db = await load(), project = getProject(db, req.params.id, req.user.id);
    if (!project) return fail(res, 404, "Project not found.");
    const title = String(req.body.title || "").trim(), assigneeId = req.body.assigneeId || req.user.id;
    if (!title || title.length > 180) return fail(res, 400, "Task title is required and must be 180 characters or fewer.");
    if (!member(project, assigneeId)) return fail(res, 400, "Assignee must be a project member.");
    const priority = PRIORITIES.includes(req.body.priority) ? req.body.priority : "Medium";
    const task = { id: makeId(), projectId: project.id, title, description: String(req.body.description || "").trim().slice(0, 5000), status: "To Do", priority, labels: Array.isArray(req.body.labels) ? req.body.labels.map(label => String(label).trim()).filter(Boolean).slice(0, 8) : [], checklist: [], assigneeId, dueDate: String(req.body.dueDate || ""), attachments: [], comments: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    if (!validDateOnly(task.dueDate)) return fail(res, 400, "Enter a valid due date.");
    project.tasks.push(task);
    activity(db, project, req.user, "created a task", task.title, task.id);
    if (assigneeId !== req.user.id) {
      activity(db, project, req.user, "assigned a task", `${task.title} → ${db.users.find(user => user.id === assigneeId)?.name || "teammate"}`, task.id);
      notify(db, assigneeId, project.id, `${req.user.name} assigned you "${task.title}".`, "assignment");
    }
    await save(db);
    broadcast(project.id, "task-created", { taskId: task.id });
    res.status(201).json(task);
  } catch (error) { next(error); }
});
app.patch("/api/projects/:projectId/tasks/:taskId", auth, async (req, res, next) => {
  try {
    const db = await load(), project = getProject(db, req.params.projectId, req.user.id);
    const task = project?.tasks.find(item => item.id === req.params.taskId);
    if (!task) return fail(res, 404, "Task not found.");
    if (!canManage(project, req.user.id) && task.assigneeId !== req.user.id) return fail(res, 403, "You can only edit tasks assigned to you.");
    const updates = req.body;
    if (updates.title !== undefined) {
      const title = String(updates.title).trim();
      if (!title || title.length > 180) return fail(res, 400, "Task title is required and must be 180 characters or fewer.");
      task.title = title;
    }
    if (updates.description !== undefined) task.description = String(updates.description).trim().slice(0, 5000);
    if (updates.status !== undefined) {
      if (!STATUS.includes(updates.status)) return fail(res, 400, "Invalid task status.");
      if (updates.status !== task.status) {
        const previous = task.status;
        task.status = updates.status;
        activity(db, project, req.user, "changed task status", `${task.title}: ${previous} → ${task.status}`, task.id);
        if (task.assigneeId !== req.user.id) notify(db, task.assigneeId, project.id, `${req.user.name} moved "${task.title}" to ${task.status}.`, "status");
      }
    }
    if (updates.priority !== undefined) {
      if (!PRIORITIES.includes(updates.priority)) return fail(res, 400, "Invalid task priority.");
      task.priority = updates.priority;
    }
    if (updates.assigneeId !== undefined) {
      if (!member(project, updates.assigneeId)) return fail(res, 400, "Assignee must be a project member.");
      if (task.assigneeId !== updates.assigneeId) {
        task.assigneeId = updates.assigneeId;
        const assignee = db.users.find(user => user.id === task.assigneeId);
        activity(db, project, req.user, "assigned a task", `${task.title} → ${assignee?.name || "teammate"}`, task.id);
        if (task.assigneeId !== req.user.id) notify(db, task.assigneeId, project.id, `${req.user.name} assigned you "${task.title}".`, "assignment");
      }
    }
    if (updates.dueDate !== undefined) {
      if (!validDateOnly(updates.dueDate)) return fail(res, 400, "Enter a valid due date.");
      task.dueDate = String(updates.dueDate);
    }
    if (updates.labels !== undefined) {
      if (!Array.isArray(updates.labels)) return fail(res, 400, "Labels must be a list.");
      task.labels = updates.labels.map(label => String(label).trim()).filter(Boolean).slice(0, 8);
    }
    if (updates.checklist !== undefined) {
      if (!Array.isArray(updates.checklist) || updates.checklist.length > 50 || updates.checklist.some(item => !item || typeof item !== "object" || typeof item.text !== "string")) return fail(res, 400, "Checklist must contain at most 50 valid items.");
      task.checklist = updates.checklist.map(item => ({ id: String(item.id || makeId()), text: String(item.text || "").trim().slice(0, 200), done: Boolean(item.done) })).filter(item => item.text);
    }
    if (updates.attachments !== undefined) {
      if (!Array.isArray(updates.attachments) || updates.attachments.length > 5) return fail(res, 400, "A task can have up to 5 attachments.");
      for (const file of updates.attachments) {
        if (!file || typeof file.data !== "string" || file.data.length > 2_500_000 || !/^data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/]+=*$/i.test(file.data) || !/^[\w .()-]{1,120}$/.test(String(file.name || "")))
          return fail(res, 400, "Attachment is invalid or too large (maximum 1.8 MB each).");
      }
      task.attachments = updates.attachments.map(file => ({ name: String(file.name), type: String(file.type || "application/octet-stream"), data: file.data }));
    }
    task.updatedAt = new Date().toISOString();
    await save(db);
    broadcast(project.id, "task-updated", { taskId: task.id });
    res.json(task);
  } catch (error) { next(error); }
});
app.delete("/api/projects/:projectId/tasks/:taskId", auth, async (req, res, next) => {
  try {
    const db = await load(), project = getProject(db, req.params.projectId, req.user.id);
    if (!project || !canManage(project, req.user.id)) return fail(res, 403, "Only project admins or managers can delete tasks.");
    const index = project.tasks.findIndex(task => task.id === req.params.taskId);
    if (index < 0) return fail(res, 404, "Task not found.");
    const [task] = project.tasks.splice(index, 1);
    activity(db, project, req.user, "deleted a task", task.title, task.id);
    await save(db);
    broadcast(project.id, "task-deleted", { taskId: task.id });
    res.json({ message: "Task deleted." });
  } catch (error) { next(error); }
});
app.post("/api/projects/:projectId/tasks/:taskId/comments", auth, async (req, res, next) => {
  try {
    const db = await load(), project = getProject(db, req.params.projectId, req.user.id);
    const task = project?.tasks.find(item => item.id === req.params.taskId);
    const text = String(req.body.text || "").trim();
    if (!task) return fail(res, 404, "Task not found.");
    if (!text || text.length > 2000) return fail(res, 400, "Comment must contain between 1 and 2,000 characters.");
    const parentId = req.body.parentId ? String(req.body.parentId) : "";
    if (parentId && !task.comments.some(comment => comment.id === parentId)) return fail(res, 404, "Reply target not found.");
    const comment = { id: makeId(), projectId: project.id, taskId: task.id, userId: req.user.id, userName: req.user.name, text, parentId, createdAt: new Date().toISOString() };
    task.comments.push(comment);
    activity(db, project, req.user, parentId ? "replied to a comment" : "commented on a task", task.title, task.id);
    if (task.assigneeId !== req.user.id) notify(db, task.assigneeId, project.id, `${req.user.name} commented on "${task.title}".`, "comment");
    await save(db);
    broadcast(project.id, "comment-added", { taskId: task.id, comment });
    res.status(201).json(comment);
  } catch (error) { next(error); }
});
app.get("/api/projects/:id/chat", auth, async (req, res, next) => {
  try {
    const db = await load();
    if (!getProject(db, req.params.id, req.user.id)) return fail(res, 404, "Project not found.");
    res.json(db.chats.filter(message => message.projectId === req.params.id).slice(-100));
  } catch (error) { next(error); }
});
app.post("/api/projects/:id/chat", auth, async (req, res, next) => {
  try {
    const db = await load(), project = getProject(db, req.params.id, req.user.id);
    const text = String(req.body.text || "").trim();
    if (!project) return fail(res, 404, "Project not found.");
    if (!text || text.length > 2000) return fail(res, 400, "Message must contain between 1 and 2,000 characters.");
    const message = { id: makeId(), projectId: project.id, userId: req.user.id, userName: req.user.name, text, createdAt: new Date().toISOString() };
    db.chats.push(message);
    await save(db);
    broadcast(project.id, "chat-message", { message });
    res.status(201).json(message);
  } catch (error) { next(error); }
});
app.get("/api/activity", auth, async (req, res, next) => {
  try {
    const db = await load(), allowedIds = new Set(db.projects.filter(project => member(project, req.user.id)).map(project => project.id));
    res.json(db.activities.filter(item => allowedIds.has(item.projectId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50));
  } catch (error) { next(error); }
});
app.get("/api/notifications", auth, async (req, res, next) => {
  try {
    const db = await load(), now = Date.now(), limit = now + 24 * 60 * 60 * 1000;
    let createdReminder = false;
    for (const project of db.projects.filter(item => member(item, req.user.id))) {
      for (const task of project.tasks) {
        const due = task.dueDate ? new Date(`${task.dueDate}T23:59:59`).getTime() : 0;
        if (task.assigneeId === req.user.id && task.status !== "Done" && due > now && due <= limit && !db.notifications.some(n => n.userId === req.user.id && n.type === "deadline" && n.projectId === project.id && n.message.includes(task.id))) {
          notify(db, req.user.id, project.id, `Task due soon: "${task.title}" (${task.id})`, "deadline");
          createdReminder = true;
        }
      }
    }
    if (createdReminder) await save(db);
    res.json(db.notifications.filter(item => item.userId === req.user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100));
  } catch (error) { next(error); }
});
app.patch("/api/notifications/read", auth, async (req, res, next) => {
  try {
    const db = await load();
    for (const notification of db.notifications) if (notification.userId === req.user.id) notification.read = true;
    await save(db);
    res.json({ message: "Notifications marked as read." });
  } catch (error) { next(error); }
});
app.get("/api/health", (req, res) => res.json({ ok: true, storage: mongoReady ? "mongodb" : "json" }));

io.use((socket, next) => {
  storageReady.then(() => {
    try { socket.user = jwt.verify(socket.handshake.auth?.token || "", SECRET); next(); }
    catch { next(new Error("Unauthorized")); }
  }).catch(next);
});
io.on("connection", socket => {
  const onlineInRoom = room => Array.from(io.sockets.adapter.rooms.get(room) || [])
    .map(id => io.sockets.sockets.get(id)).filter(Boolean)
    .map(client => ({ id: client.user.id, name: client.user.name }));
  socket.join(`user:${socket.user.id}`);
  socket.on("project:leave", () => {
    const rooms = Array.from(socket.rooms).filter(room => room.startsWith("project:"));
    for (const room of rooms) {
      socket.leave(room);
      setTimeout(() => io.to(room).emit("presence:update", onlineInRoom(room)), 0);
    }
  });
  socket.on("project:join", async projectId => {
    try {
      const db = await load();
      if (!getProject(db, String(projectId), socket.user.id)) return;
      socket.join(`project:${projectId}`);
      io.to(`project:${projectId}`).emit("presence:update", onlineInRoom(`project:${projectId}`));
    } catch (error) { console.error("Socket project join failed:", error.message); }
  });
  socket.on("disconnecting", () => {
    for (const room of socket.rooms) {
      if (room.startsWith("project:")) {
        const projectId = room.slice("project:".length);
        setTimeout(() => io.to(room).emit("presence:update", onlineInRoom(room)), 0);
      }
    }
  });
});

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: "An unexpected server error occurred." });
});

async function initializeStorage() {
  if (process.env.NODE_ENV === "production") {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET === "change-this-secret-before-deployment")
      throw new Error("Set a strong JWT_SECRET in the deployment environment.");
    if (!process.env.MONGODB_URI)
      throw new Error("Set MONGODB_URI to a hosted MongoDB database before deploying.");
  }
  if (process.env.MONGODB_URI) {
    await models.mongoose.connect(process.env.MONGODB_URI);
    mongoReady = true;
    if (await models.User.countDocuments() === 0) {
      const legacy = readLegacy();
      if (legacy.users.length || legacy.projects.length) await saveMongo(legacy);
    }
    const database = models.mongoose.connection.db;
    const adapterCollectionName = "socket.io-adapter-events";
    const exists = await database.listCollections({ name: adapterCollectionName }, { nameOnly: true }).hasNext();
    if (!exists) {
      try { await database.createCollection(adapterCollectionName, { capped: true, size: 1e6 }); }
      catch (error) { if (error.codeName !== "NamespaceExists") throw error; }
    }
    io.adapter(createAdapter(database.collection(adapterCollectionName)));
    console.log("Connected to MongoDB.");
  }
}
storageReady = initializeStorage();
storageReady.catch(error => console.error("Storage initialization failed:", error.message));

async function start() {
  await storageReady;
  server.listen(PORT, () => console.log(`TaskBoard Lite Pro running at http://localhost:${PORT}`));
}
if (require.main === module) {
  start().catch(error => {
    console.error("Failed to start TaskBoard Lite:", error);
    process.exitCode = 1;
  });
}
module.exports = server;
