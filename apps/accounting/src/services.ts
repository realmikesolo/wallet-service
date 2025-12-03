import { setTimeout } from 'node:timers/promises';
import type { Logger } from 'logger';

export async function checkKYC(logger: Logger, amount: number): Promise<{ kycPassed: boolean }> {
  logger.info('checkKYC started');
  await setTimeout(200);
  logger.info('checkKYC done');

  return {
    kycPassed: amount < 10000,
  };
}

export async function checkAML(logger: Logger, amount: number): Promise<{ amlPassed: boolean }> {
  logger.info('checkAML started');

  await setTimeout(200);

  logger.info('checkAML done');
  return {
    amlPassed: amount < 5000,
  };
}
