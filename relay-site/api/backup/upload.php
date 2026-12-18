<?php
/* 拾光云端备份：上传一段密文（请求体是原始字节）。文件末尾不写 ?>，免得多出一个字节进响应。 */
require dirname(__DIR__, 2) . '/app/backup.php';
License\backup_upload();
