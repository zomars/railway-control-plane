-- AlterTable
ALTER TABLE "service_registry" ADD COLUMN     "isControlPlane" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "resourceCpu" TEXT,
ADD COLUMN     "resourceMemory" TEXT;
