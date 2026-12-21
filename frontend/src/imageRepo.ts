/** The Factorio image repository's format, checked as it's typed; the backend's `services/imageRepo.ts` checks it again on save. */
const PART = '[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
const HOST = '(?:[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)*(?::\\d+)?)';
const REPO = new RegExp(`^(?:${HOST}/)?${PART}(?:/${PART})*$`);

/** `user/name`, `name` or `registry:port/path/name`, without a tag or spaces. */
export const isImageRepo = (repo: string): boolean => REPO.test(repo);
