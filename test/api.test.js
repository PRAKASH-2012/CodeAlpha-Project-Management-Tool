const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const test = require("node:test");

const root = path.join(__dirname, "..");

async function unusedPort() {
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

async function request(base, route, { token, method = "GET", body } = {}) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: response.status, data: await response.json() };
}

test("authenticated collaboration APIs support projects, tasks, comments, chat, and notifications", async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "taskboard-pro-"));
  const port = await unusedPort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, "server.js")], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DATA_FILE: path.join(folder, "data.json"), JWT_SECRET: "automated-test-secret" },
    stdio: "ignore",
    windowsHide: true
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([once(child, "exit"), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    fs.rmSync(folder, { recursive: true, force: true });
  });

  let health;
  for (let attempt = 0; attempt < 50; attempt++) {
    try { health = await request(base, "/api/health"); if (health.status === 200) break; }
    catch { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  assert.equal(health?.data.storage, "json");
  assert.equal((await request(base, "/api/projects")).status, 401);

  const ownerSignup = await request(base, "/api/register", { method: "POST", body: { name: "Avery Owner", email: "avery@example.test", password: "password1" } });
  const memberSignup = await request(base, "/api/register", { method: "POST", body: { name: "Morgan Member", email: "morgan@example.test", password: "password2" } });
  assert.equal(ownerSignup.status, 201);
  assert.equal(memberSignup.status, 201);
  const owner = ownerSignup.data, member = memberSignup.data;

  const createdProject = await request(base, "/api/projects", { method: "POST", token: owner.token, body: { name: "Pro launch", description: "Ship the next release" } });
  assert.equal(createdProject.status, 201);
  const projectId = createdProject.data.id;
  assert.equal((await request(base, `/api/projects/${projectId}/members`, { method: "POST", token: owner.token, body: { email: "morgan@example.test", role: "Member" } })).status, 200);

  const createdTask = await request(base, `/api/projects/${projectId}/tasks`, {
    method: "POST", token: owner.token,
    body: { title: "Test assignment", description: "Check task CRUD", assigneeId: member.user.id, priority: "High", dueDate: new Date().toISOString().slice(0, 10), labels: ["Release"] }
  });
  assert.equal(createdTask.status, 201);
  const taskId = createdTask.data.id;
  assert.equal(createdTask.data.priority, "High");
  assert.equal((await request(base, `/api/projects/${projectId}/tasks/${taskId}`, { method: "DELETE", token: member.token })).status, 403);
  assert.equal((await request(base, `/api/projects/${projectId}/members/${member.user.id}`, { method: "PATCH", token: owner.token, body: { role: "Project Manager" } })).status, 200);
  assert.equal((await request(base, `/api/projects/${projectId}/members/${member.user.id}`, { method: "PATCH", token: member.token, body: { role: "Admin" } })).status, 403);
  assert.equal((await request(base, `/api/projects/${projectId}/members`, { method: "POST", token: member.token, body: { email: "avery@example.test" } })).status, 403);
  const assignedNotifications = await request(base, "/api/notifications", { token: member.token });
  assert.ok(assignedNotifications.data.some(notification => notification.type === "assignment"));
  assert.ok(assignedNotifications.data.some(notification => notification.type === "deadline"));

  const updatedTask = await request(base, `/api/projects/${projectId}/tasks/${taskId}`, {
    method: "PATCH", token: member.token, body: { status: "In Progress", priority: "Medium", checklist: [{ text: "Review", done: true }] }
  });
  assert.equal(updatedTask.status, 200);
  assert.equal(updatedTask.data.checklist[0].done, true);
  assert.equal((await request(base, `/api/projects/${projectId}/tasks/${taskId}`, { method: "PATCH", token: owner.token, body: { status: "Done" } })).status, 200);
  assert.ok((await request(base, "/api/notifications", { token: member.token })).data.some(notification => notification.type === "status"));

  const comment = await request(base, `/api/projects/${projectId}/tasks/${taskId}/comments`, { method: "POST", token: owner.token, body: { text: "How is this going?" } });
  assert.equal(comment.status, 201);
  const reply = await request(base, `/api/projects/${projectId}/tasks/${taskId}/comments`, { method: "POST", token: member.token, body: { text: "On track.", parentId: comment.data.id } });
  assert.equal(reply.status, 201);
  assert.equal(reply.data.parentId, comment.data.id);
  assert.ok((await request(base, "/api/notifications", { token: member.token })).data.some(notification => notification.type === "comment"));

  const chat = await request(base, `/api/projects/${projectId}/chat`, { method: "POST", token: member.token, body: { text: "Release check-in" } });
  assert.equal(chat.status, 201);
  assert.equal((await request(base, `/api/projects/${projectId}/chat`, { token: owner.token })).data[0].text, "Release check-in");
  assert.ok((await request(base, "/api/activity", { token: owner.token })).data.some(item => item.action === "changed task status"));
  assert.equal((await request(base, "/api/notifications/read", { method: "PATCH", token: member.token, body: {} })).status, 200);
  assert.ok((await request(base, "/api/notifications", { token: member.token })).data.every(notification => notification.read));

  assert.equal((await request(base, `/api/projects/${projectId}/tasks/${taskId}`, { method: "DELETE", token: owner.token })).status, 200);
  assert.equal((await request(base, "/api/projects", { token: owner.token })).data[0].tasks.length, 0);
});

test("production startup fails closed without JWT and MongoDB configuration", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "taskboard-pro-config-"));
  const port = await unusedPort();
  const child = spawn(process.execPath, [path.join(root, "server.js")], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DATA_FILE: path.join(folder, "data.json"), NODE_ENV: "production", JWT_SECRET: "", MONGODB_URI: "" },
    stdio: "ignore",
    windowsHide: true
  });
  try {
    const [code] = await once(child, "exit");
    assert.equal(code, 1);
  } finally {
    if (child.exitCode === null) child.kill();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
