CREATE INDEX "ExamWindow_examId_idx" ON "ExamWindow"("examId");
CREATE INDEX "Inscription_examWindowId_idx" ON "Inscription"("examWindowId");
CREATE INDEX "ExamAttempt_examId_idx" ON "ExamAttempt"("examId");
CREATE INDEX "ExamAttempt_examWindowId_idx" ON "ExamAttempt"("examWindowId");
