export const Actions = {
  WorkspaceAdmin: "workspace:admin",
  ProjectRead: "project:read",
  ProjectWrite: "project:write",
  ServerRead: "server:read",
  ServerWrite: "server:write",
  ServerInvoke: "server:invoke",
  ServerAdmin: "server:admin",
  ServerImportSubmit: "server:import.submit",
  ServerApprove: "server:approve",
  ToolInvoke: "tool:invoke",
  ResourceRead: "resource:read",
  PluginInstall: "plugin:install",
  ConfigWrite: "config:write",
  AuditRead: "audit:read",
  EventRouteSubmit: "event:route.submit",
  EventRouteApprove: "event:route.approve",
  EventPublish: "event:publish",
  SpaceAppCreate: "space:app.create",
  SpaceAppApprove: "space:app.approve",
} as const;

export type Action = (typeof Actions)[keyof typeof Actions];
