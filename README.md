# TaskBoard Lite Pro

A responsive collaborative project and task manager with a clean purple-and-white workspace, optional dark mode, Kanban boards, team chat, activity tracking, notifications, and live updates.

## Features

- JWT authentication and bcrypt password hashing
- Workspace dashboard for project/task totals, completion, pending work, overdue tasks, and recent activity
- Project creation and membership invitations by registered email
- Admin, Project Manager, and Member project roles
- Kanban task board with drag-and-drop status changes and status, priority, assignee, and due-date filters
- Task CRUD, priorities, labels, due dates, checklists, and file attachments (up to 1.8 MB per file)
- Task comments and threaded replies
- Project chat, activity timeline, task assignment/status/comment notifications, and online presence
- Socket.IO live board updates, chat messages, notifications, and team presence
- Responsive layout, search, and persisted light/dark theme preference

## Requirements

- Node.js 20.19 or newer
- MongoDB (optional; local JSON persistence is available for a quick demo)

## Setup in VS Code

1. Open the `TaskBoard-Lite` folder in VS Code.
2. Open **Terminal → New Terminal** and run:

   ```sh
   npm install
   ```

3. Copy `.env.example` to `.env`. Set a long, unique `JWT_SECRET`. To use MongoDB, set `MONGODB_URI` to your local or hosted MongoDB connection string. Leave it empty to use `data.json`.
4. Start the server:

   ```sh
   npm start
   ```

5. Visit [http://localhost:3000](http://localhost:3000), create an account, and create a project.
6. To collaborate, create a second account (or register another person) and invite that account by its registered email from the project board.

In the VS Code terminal, environment variables in `.env` are loaded automatically. For a production deployment, configure `JWT_SECRET` and `MONGODB_URI` in the host's secret/environment settings; do not commit `.env`.

## Deploy to Vercel

1. Create a MongoDB Atlas cluster and database user. Allow connections from Vercel (or use Atlas Network Access according to your security requirements), then copy the connection URI without sharing it in source control.
2. Import `PRAKASH-2012/CodeAlpha-Project-Management-Tool` into Vercel. Vercel detects the Express app and serves the files in `public/`.
3. In the Vercel project settings, add `JWT_SECRET` as a long, unique secret and `MONGODB_URI` as the Atlas connection URI for **Production**, **Preview**, and **Development** as needed.
4. Deploy the project. Production startup intentionally fails closed if either variable is missing. Do not use JSON-file mode for production.

The Socket.IO MongoDB adapter uses MongoDB change streams to coordinate realtime events between server instances. This requires an Atlas replica set (Atlas clusters provide one). Vercel WebSockets are in public beta; the client uses the WebSocket transport and reconnects/resubscribes when a connection closes.

## MongoDB and existing data

When `MONGODB_URI` is set, the app connects to MongoDB and stores users, projects, tasks, comments, notifications, activity records, and chat messages in separate collections. On the first connection to an empty database, it imports existing `data.json` users, projects, tasks, and comments when that file is present.

Without `MONGODB_URI`, the app keeps using the original `data.json` storage so the project runs without a MongoDB service. Existing project members and tasks are normalized in memory, and the original JSON file remains usable. JSON-file mode is intended for local demos and single-process development, not concurrent or multi-server deployment.

## Roles

- **Admin:** Invite teammates, set project roles, manage and delete project tasks.
- **Project Manager:** Manage project tasks and move work forward.
- **Member:** View the project and work on tasks assigned to them.

The project creator is an Admin. Task assignment requires project membership.

## Testing

Run the API integration tests with:

```sh
npm test
```

The tests start an isolated local server and temporary JSON database; they do not modify your `data.json`.

## Notes

- Socket.IO events are authorized using the user's JWT and project membership.
- Deadline reminders are generated when a signed-in client checks notifications, including periodic checks while the app is open.
- Attachments are stored with their task records. Use a configured MongoDB database for collaborative persistence; the JSON mode remains a local demo store.
- Use a unique production `JWT_SECRET`, HTTPS, and a managed MongoDB deployment before exposing the application publicly.
