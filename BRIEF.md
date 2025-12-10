# Architectural Specification: The Railway Control Plane (RCP)

## 1. Executive Summary & Context

- **Role**: You are building a "Control Plane" application hosted directly on Railway.app.
- **Objective**: Manage the lifecycle of other Railway services ("Workers") within the same project to implement an "On-Demand" infrastructure model.
- **Core Mechanism**: The App acts as the Source of Truth for infrastructure. It:
    - Provisions services from Docker Images (Service Factory).
    - Starts services via GraphQL (Trigger Deploy).
    - Stops services via GraphQL (Remove Deployment / Scale to Zero).
    - Monitors status via Webhooks.
- **Hard Constraint**: The Control Plane is a persistent service. It must manage ephemeral workers without ever accidentally killing itself ("Suicide Prevention").

## 2. Recommended Tech Stack (T3 Standard)

- **Framework**: Next.js (App Router)
- **Language**: TypeScript (Strict)
- **Communication**: tRPC (End-to-end type safety between Dashboard and Backend)
- **Database**: PostgreSQL (Hosted via Railway Plugin in the same project)
- **ORM**: Prisma
- **State Management**: TanStack Query (React Query)
- **API Client**: `graphql-request` (interacting with `https://backboard.railway.app/graphql/v2`)

## 3. Data Architecture: The "Service Registry"

The Registry acts as both a Factory Recipe and an Enrichment Layer. It stores how to build the service (Image, Port), allowing us to recreate it if it doesn't exist.

### Database Schema (Prisma Reference)

```prisma
model ServiceRegistry {
  id                  String   @id @default(uuid())
  name                String   // e.g., "N8N Workflow"
  
  // Provisioning Recipe (The "Factory" inputs)
  image               String?  // e.g. "docker.n8n.io/n8nio/n8n"
  port                Int      @default(80)
  envVars             Json?    // Stored as { "KEY": "VALUE" }

  // Railway Infrastructure Configuration
  railwayServiceId    String?  @unique // Nullable until provisioned
  railwayProjectId    String?  // If null, assume "Same Project" (Local)
  railwayEnvId        String   // Target environment ID
  
  // Service Behavior
  type                ServiceType @default(WORKER)

  // Locking & Safety
  isLocked            Boolean  @default(false)
  
  // Networking Strategy
  networkingType      NetworkingType @default(PRIVATE_MESH)
  
  // State Tracking
  status              ServiceStatus  @default(STOPPED)
  lastDeploymentId    String?
  updatedAt           DateTime @updatedAt
}

enum ServiceType {
  WORKER  // Long-running server (Start -> Stop manually)
  JOB     // One-off task (Start -> Runs -> Exits -> Auto-Stop)
}

enum NetworkingType {
  PRIVATE_MESH    // Use http://{service}.railway.internal
  PUBLIC_INTERNET // Use https://{service}.up.railway.app
}

enum ServiceStatus {
  STOPPED
  PROVISIONING  // New: Creating the service shell
  BOOTING
  ACTIVE
  COMPLETED     // For Jobs that finished successfully
  STOPPING
  ERROR
  ORPHANED      // Exists in DB but deleted in Railway
}
```

## 4. The Finite State Machine (FSM)

The backend must enforce these transitions strictly.

| From | To | Trigger | Logic |
| :--- | :--- | :--- | :--- |
| **STOPPED** | **PROVISIONING** | User Action (Start) | (If `railwayServiceId` is NULL)<br>1. Call `serviceCreate`.<br>2. Call `variableCollectionUpsert`.<br>3. Save `railwayServiceId`. |
| **PROVISIONING** | **BOOTING** | System | Transition immediately after Service Create success. |
| **STOPPED** | **BOOTING** | User Action (Start) | (If `railwayServiceId` exists)<br>1. Call `serviceInstanceRedeploy`. |
| **BOOTING** | **ACTIVE** | Webhook | Received `DEPLOYMENT_SUCCESS` from Railway. |
| **BOOTING** | **ERROR** | Webhook | Received `DEPLOYMENT_FAILED` or `CRASHED`. |
| **ACTIVE** | **STOPPING** | User Action | 1. Set DB `STOPPING`.<br>2. Call `deploymentRemove`. |
| **ACTIVE** | **COMPLETED** | Webhook | (Job Mode) Service exited with Code 0. |
| **COMPLETED** | **STOPPED** | System Auto | (Job Mode) Cleanup. Call `deploymentRemove`. |

## 5. Implementation Specifications

### A. The Service Manager (GraphQL Wrapper)

Create a class `RailwayServiceManager` that handles the API interactions.

1.  **Provisioning Logic (`createService`)**
    -   If the service has no `railwayServiceId`, we must create the infrastructure first.
    -   **Mutation**: `serviceCreate` (creates the empty service shell).
    -   **Mutation**: `variableCollectionUpsert` (injects the `envVars` JSON from the Registry).
    -   **Mutation**: `serviceInstanceDeploy` (triggers initial deploy with the image).

2.  **The "Start" Logic (`deployService`)**
    -   **Check**: Does `railwayServiceId` exist in DB?
    -   **NO**: Run `createService` pipeline first.
    -   **YES**: Run `serviceInstanceRedeploy` (or `serviceInstanceDeploy` if image changed).

3.  **Suicide Prevention (CRITICAL)**

    ```typescript
    const CURRENT_SERVICE_ID = process.env.RAILWAY_SERVICE_ID;
    if (targetServiceId === CURRENT_SERVICE_ID) {
      throw new FatalError("OPERATION_DENIED: Control Plane cannot kill itself.");
    }
    ```

### B. Service Discovery & Sync

To ensure the DB does not drift from reality, implement a `syncWithRailway()` method.
-   **Upsert Strategy**: Map existing Railway services to DB records. Existing services get `PROVISIONING` skipped.

### C. Networking & Connectivity

-   If **PRIVATE_MESH**: Construct URLs using the internal DNS: `http://${serviceLabel}.railway.internal:${port}`.
-   If **PUBLIC_INTERNET**: Use the public domain.

### D. Webhook Ingestion

-   **Route**: `/api/webhooks/railway`
-   **Security**: Verify `X-Railway-Signature`.
-   **Logic**: Handle `SUCCESS`, `FAILED`, and `CRASHED` events to update status.

### E. Job Lifecycle (The Task Runner)

-   For services marked as type: `JOB`, automatically trigger `stopService` when they complete.

### F. Observability (The Debugger)

-   Support `subscription { deploymentLogs }` for real-time debugging.

## 6. Development Priorities

1.  **Setup**: Initialize Next.js + tRPC + Prisma + Railway Postgres.
2.  **Core**: Implement `ServiceManager` with Provisioning and Deployment logic.
3.  **Sync**: Implement the Webhook Handler.
4.  **UI**: Build the Dashboard with a "New Service" form (Image/EnvVars input) and Lifecycle controls.
