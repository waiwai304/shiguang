<?php
/* 拾光云端备份：第一次来时按编号建“保险箱”，之后验证凭证。 */
require dirname(__DIR__, 2) . '/app/backup.php';
License\backup_bind();
