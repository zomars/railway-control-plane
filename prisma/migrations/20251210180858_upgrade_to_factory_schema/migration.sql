/*
  Warnings:

  - You are about to drop the column `targetImage` on the `service_registry` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "ServiceType" AS ENUM ('WORKER', 'JOB');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ServiceStatus" ADD VALUE 'PROVISIONING';
ALTER TYPE "ServiceStatus" ADD VALUE 'COMPLETED';

-- AlterTable
ALTER TABLE "service_registry" DROP COLUMN "targetImage",
ADD COLUMN     "envVars" JSONB,
ADD COLUMN     "image" TEXT,
ADD COLUMN     "port" INTEGER NOT NULL DEFAULT 80,
ADD COLUMN     "type" "ServiceType" NOT NULL DEFAULT 'WORKER',
ALTER COLUMN "railwayServiceId" DROP NOT NULL;
