-- CreateEnum
CREATE TYPE "ServiceStatus" AS ENUM ('STOPPED', 'BOOTING', 'ACTIVE', 'STOPPING', 'ERROR', 'ORPHANED');

-- CreateEnum
CREATE TYPE "NetworkingType" AS ENUM ('PRIVATE_MESH', 'PUBLIC_INTERNET');

-- CreateTable
CREATE TABLE "service_registry" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "railwayServiceId" TEXT NOT NULL,
    "railwayProjectId" TEXT,
    "railwayEnvId" TEXT NOT NULL,
    "targetImage" TEXT,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "networkingType" "NetworkingType" NOT NULL DEFAULT 'PRIVATE_MESH',
    "status" "ServiceStatus" NOT NULL DEFAULT 'STOPPED',
    "lastDeploymentId" TEXT,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_registry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_registry_railwayServiceId_key" ON "service_registry"("railwayServiceId");

-- CreateIndex
CREATE INDEX "service_registry_status_idx" ON "service_registry"("status");

-- CreateIndex
CREATE INDEX "service_registry_railwayServiceId_idx" ON "service_registry"("railwayServiceId");
