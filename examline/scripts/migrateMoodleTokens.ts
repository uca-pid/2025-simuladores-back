import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { encryptMoodleToken, isEncryptedMoodleToken } from "../src/utils/moodleToken.ts";

const prisma = new PrismaClient();

async function migrateMoodleTokens() {
  const windows = await prisma.examWindow.findMany({
    where: { moodleToken: { not: null } },
    select: { id: true, moodleToken: true },
  });
  const legacyTokens = windows.filter(
    (window): window is typeof window & { moodleToken: string } =>
      typeof window.moodleToken === "string" && !isEncryptedMoodleToken(window.moodleToken)
  );

  if (legacyTokens.length > 0) {
    await prisma.$transaction(
      legacyTokens.map(window =>
        prisma.examWindow.update({
          where: { id: window.id },
          data: { moodleToken: encryptMoodleToken(window.moodleToken) },
        })
      )
    );
  }

  console.info(`Tokens de Moodle cifrados: ${legacyTokens.length}`);
}

migrateMoodleTokens()
  .catch(error => {
    console.error("No se pudieron cifrar los tokens de Moodle:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
