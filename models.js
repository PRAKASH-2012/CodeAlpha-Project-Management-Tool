const mongoose = require("mongoose");

const schemaOptions = { versionKey: false, timestamps: true };
const User = mongoose.model("User", new mongoose.Schema({
  _id: String, name: String, email: { type: String, unique: true }, password: String
}, schemaOptions));
const Project = mongoose.model("Project", new mongoose.Schema({
  _id: String, name: String, description: String, ownerId: String,
  members: [{ userId: String, role: { type: String, enum: ["Admin", "Project Manager", "Member"] } }],
  createdAt: String
}, schemaOptions));
const Task = mongoose.model("Task", new mongoose.Schema({
  _id: String, projectId: String, title: String, description: String, status: String,
  priority: String, labels: [String], checklist: [{ id: String, text: String, done: Boolean }],
  assigneeId: String, dueDate: String, attachments: [{ name: String, type: String, data: String }],
  createdAt: String, updatedAt: String
}, schemaOptions));
const Comment = mongoose.model("Comment", new mongoose.Schema({
  _id: String, projectId: String, taskId: String, userId: String, userName: String,
  text: String, parentId: String, createdAt: String
}, schemaOptions));
const Notification = mongoose.model("Notification", new mongoose.Schema({
  _id: String, userId: String, projectId: String, message: String, type: String,
  read: Boolean, createdAt: String
}, schemaOptions));
const Activity = mongoose.model("Activity", new mongoose.Schema({
  _id: String, projectId: String, taskId: String, userId: String, userName: String,
  action: String, detail: String, createdAt: String
}, schemaOptions));
const ChatMessage = mongoose.model("ChatMessage", new mongoose.Schema({
  _id: String, projectId: String, userId: String, userName: String,
  text: String, createdAt: String
}, schemaOptions));

module.exports = { mongoose, User, Project, Task, Comment, Notification, Activity, ChatMessage };
