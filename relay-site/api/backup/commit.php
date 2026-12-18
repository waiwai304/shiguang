<?php
/* 拾光云端备份：各段传完之后合并成一份，核对长度和 SHA-256。 */
require dirname(__DIR__, 2) . '/app/backup.php';
License\backup_commit();
