<?php
/* 后台里新加的两页：「AI 中转」「云端备份」。登录、CSRF、审计都复用现有的（app/admin.php）。 */
require __DIR__ . '/app/admin.php';
require __DIR__ . '/app/relay.php';
require __DIR__ . '/app/backup.php';
if (License\backup_admin_request()) License\backup_admin();
else License\relay_admin();
