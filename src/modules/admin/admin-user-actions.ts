export const ADMIN_USER_ACTIONS = {
  roleChanged: 'admin.user.role_changed',
  deactivated: 'admin.user.deactivated',
  reactivated: 'admin.user.reactivated',
  deleted: 'admin.user.deleted',
  passwordResetRequested: 'admin.user.password_reset_requested',
} as const;

export type AdminUserAction =
  (typeof ADMIN_USER_ACTIONS)[keyof typeof ADMIN_USER_ACTIONS];
