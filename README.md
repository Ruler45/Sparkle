# Kronicle

A production workspace with a React frontend and a separate Express API. Firebase handles Google sign-in. SQLite stores users, roles, projects, memberships, and project records.

## Run locally

Use Node.js 24 or newer. The workspace’s ignored environment files are already configured for the registered Firebase web app. For another checkout or Firebase project, copy each app’s `.env.example` to `frontend/.env.local` and `backend/.env`, respectively, and supply that project's values.

In one terminal:

```powershell
cd backend
npm install
npm run dev
```

In a second terminal:

```powershell
cd frontend
npm install
npm run dev
```

Open [the landing page](http://localhost:5173). The API defaults to port 3001. In Firebase Authentication, enable the Google provider and add `localhost` to Authorized domains for local development. Use the same Firebase project ID in both apps. The API verifies Firebase ID tokens and only accepts tokens from verified Google accounts. It uses public signing keys, so local setup requires the web SDK configuration and the Firebase project ID.

## Workspace roles

| Role | Own projects | Shared projects | Workspace members |
| --- | --- | --- | --- |
| User | — | — | — |
| Admin | Create, view, edit, and share | View and edit | View members and assign roles |
| Producer | Create, view, edit, and share | View and edit | |
| Writer | Create, view, edit, and share | View | |

Every account starts as a User and returns to the landing page until an Admin assigns a workspace role. Admins can set roles from the Team page. To set up the first Admin, have that person sign in once, then run `npm run grant-admin -- your-google-email@example.com` from `backend`. They can sign in again after the command succeeds.

Project owners can grant or remove access by Google email after the collaborator has signed in at least once. Sharing adds the project to the collaborator’s **Shared with me** view once they have a workspace role.

The API stores data in `backend/data/kronicle.sqlite` by default. Set `DATABASE_PATH` to use a different location. Keep the database on a persistent volume if you deploy the backend. A deployed frontend needs its public origin in `FRONTEND_ORIGIN` and Firebase Authorized domains, and its host must serve `index.html` for client-side routes.

## Project pages and storage

Overview remains the project’s home page. Script Management stores a script name, plain-text content, and an assigned script number. Enter a positive whole number when adding a script. Repeated numbers within a project are assigned suffixes such as `2.1` and `2.2`. Viewers can search by name, number, or content and select a script to read it. Project editors can add, edit, and delete scripts. An edit keeps the assigned suffix when the base number stays the same. Video Production stores planned videos and their status.

Asset Center stores image drafts for characters, props, and scenes. Each draft has a UUID, name, description, type, and optional prompt. The asset table reserves a CDN provider, storage key, and image URL for generated images. Generation controls become available when an agent and image storage are connected. Schema version 5 preserves earlier file links in `legacy_project_asset_links`.

Asset Variants lists each project asset as a base asset and supports linked child variants. Variants share the base asset type, keep their own name, description, prompt, remarks, and image history, and are deleted automatically when their base asset is removed. SQLite stores the parent link as a nullable self-reference on `project_assets`; a PostgreSQL adapter can map it to a nullable `base_asset_id uuid` foreign key with `ON DELETE CASCADE`.

Image generation combines the generated asset prompt with a project-wide visual manual and a preset for the asset type. The default visual manual is **US Drama**. Character images use one four-panel standing turnaround sheet on a plain off-white or light-gray background; props use one four-quadrant reference sheet on the same kind of background; scenes use a cinematic 16:9 establishing image. The generated asset prompt remains the source for subject appearance and condition.

In Script Management, select a script and choose **Extract assets**. The workflow sends its saved title and text to ArgoLink, then saves the returned characters, scenes, and props with short descriptions and blank prompts. It skips assets with a matching type and name.

Set `ARGOLINK_API_KEY` in the backend’s ignored `.env` and restart the API to enable extraction. The default OpenAI model is `gpt-5.6-luna`. Use `ARGOLINK_MODEL` to select another compatible GPT model. [ArgoLink integration guide](https://argolink.io/en/docs)

The SQLite adapter applies versioned migrations for `project_scripts`, `project_assets`, and `project_video_productions`. Each table has a UUID primary key, project and creator foreign keys, and an index for listing records by project. Project deletion cascades to its records. The tables store timestamps in UTC. Schema version 3 maps existing script titles and summaries to names and content. Version 4 preserves previously displayed script numbers and stores the base and suffix as separate integers. Keep the API’s displayed script number as a string and preserve atomic suffix allocation when implementing the PostgreSQL adapter.

To switch to PostgreSQL, implement the awaited store methods in a PostgreSQL adapter and run an equivalent schema migration. Map project and record IDs to `uuid`, keep Firebase user IDs as text, and map timestamp columns to `timestamptz`. Keep the API response shape and UTC ISO timestamp serialization at the adapter boundary. [PostgreSQL constraints](https://www.postgresql.org/docs/current/ddl-constraints.html)

## Production agent

Video Production provides a saved-script reader and an ArgoLink production agent. Select a project script to request script analysis or draft a Director's Manual, storyboard table, or storyboard outline in chat. Conversations persist per project and script in production_agent_messages (SQLite schema version 10). A PostgreSQL adapter can map IDs and foreign keys to uuid and timestamps to 	imestamptz. Drafts currently remain in the conversation rather than being written to separate manual or storyboard documents. Configure ARGOLINK_API_KEY in ackend/.env to enable the agent.
