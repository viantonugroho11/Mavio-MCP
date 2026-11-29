/** Kept apart from inspector.module.ts: the module imports the controller, so the
 * controller cannot import this token from the module without a TDZ cycle. */
export const INSPECTOR_SERVICE = Symbol("INSPECTOR_SERVICE");
