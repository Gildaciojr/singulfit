-- AlterTable
ALTER TABLE "workout_days" ADD COLUMN     "estimatedKcalMax" INTEGER,
ADD COLUMN     "estimatedKcalMin" INTEGER,
ADD COLUMN     "estimatedMinutesMax" INTEGER,
ADD COLUMN     "estimatedMinutesMin" INTEGER,
ADD COLUMN     "kcalBodyWeightKg" DECIMAL(6,2),
ADD COLUMN     "kcalConfidence" TEXT,
ADD COLUMN     "kcalEstimateVersion" TEXT;
