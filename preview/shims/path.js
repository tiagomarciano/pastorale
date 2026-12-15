export const join = (...a) => a.join('/').replace(/\/+/g, '/');
export const dirname = p => p.replace(/\/[^/]*$/, '') || '/';
export const resolve = p => p;
export default { join, dirname, resolve };
