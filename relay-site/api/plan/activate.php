<?php
/* 拾光套餐：开通。入口写成 .php 文件，不带斜杠的目录地址会被 nginx 301，POST 跟不过去。 */
require dirname(__DIR__, 2) . '/app/relay.php';
License\plan_activate();
