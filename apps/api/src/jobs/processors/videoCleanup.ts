import { conditionVideoService } from '../../modules/handover/condition-video.service';
import { logger } from '../../utils/logger';

/** Hourly: deletes condition videos 10 days after they were uploaded. */
export async function videoCleanup() {
  const result = await conditionVideoService.deleteExpired();
  if (result.deleted || result.strays) logger.info(result, 'expired condition videos deleted');
  return result;
}
