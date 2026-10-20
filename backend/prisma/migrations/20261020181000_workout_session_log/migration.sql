-- CreateEnum
CREATE TYPE "WorkoutSessionStatus" AS ENUM ('COMPLETED', 'PARTIAL');

-- CreateEnum
CREATE TYPE "WorkoutSessionSource" AS ENUM ('CONVERSATION_REPORT', 'PROACTIVE_REPLY');

-- CreateTable
CREATE TABLE "workout_session_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workoutPlanId" TEXT,
    "workoutDayId" TEXT,
    "status" "WorkoutSessionStatus" NOT NULL,
    "source" "WorkoutSessionSource" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "reportedAt" TIMESTAMP(3) NOT NULL,
    "reportedMinutes" INTEGER,
    "estimatedKcalMin" INTEGER,
    "estimatedKcalMax" INTEGER,
    "kcalBodyWeightKg" DECIMAL(6,2),
    "kcalEstimateVersion" TEXT,
    "sourceMessageId" TEXT,
    "scheduledMessageId" TEXT,
    "operationKey" TEXT NOT NULL,
    "voidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workout_session_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "workout_session_logs_operationKey_key" ON "workout_session_logs"("operationKey");

-- CreateIndex
CREATE INDEX "workout_session_logs_userId_occurredAt_idx" ON "workout_session_logs"("userId", "occurredAt");

-- CreateIndex
CREATE INDEX "workout_session_logs_workoutPlanId_occurredAt_idx" ON "workout_session_logs"("workoutPlanId", "occurredAt");

-- AddForeignKey
ALTER TABLE "workout_session_logs" ADD CONSTRAINT "workout_session_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_session_logs" ADD CONSTRAINT "workout_session_logs_workoutPlanId_fkey" FOREIGN KEY ("workoutPlanId") REFERENCES "workout_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_session_logs" ADD CONSTRAINT "workout_session_logs_workoutDayId_fkey" FOREIGN KEY ("workoutDayId") REFERENCES "workout_days"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_session_logs" ADD CONSTRAINT "workout_session_logs_sourceMessageId_fkey" FOREIGN KEY ("sourceMessageId") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workout_session_logs" ADD CONSTRAINT "workout_session_logs_scheduledMessageId_fkey" FOREIGN KEY ("scheduledMessageId") REFERENCES "scheduled_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
