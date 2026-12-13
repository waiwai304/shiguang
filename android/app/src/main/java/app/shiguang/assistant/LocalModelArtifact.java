package app.shiguang.assistant;

import android.content.Context;
import android.net.Uri;
import android.system.ErrnoException;
import android.system.Os;
import android.os.SystemClock;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.function.LongConsumer;

import javax.net.ssl.HttpsURLConnection;

/** 固定版本的模型工件。下载和手动导入共用同一次写入和校验。 */
final class LocalModelArtifact {
    static final String NAME = "Qwen3 0.6B";
    static final long SIZE = 343490560L;
    private static final String FILE = "Qwen3-0.6B_dynamic_wi4b32_afp32.litertlm";
    private static final String SHA256 = "bf1aba9ce8d963124407353c6aa4cbf72eba78db21ae133de983eac672ce83e0";
    private static final String URL =
        "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/2670e142a0d16a1b685be6604e5b4f2b31a826d7/" + FILE;

    private final Context context;
    private final File dir;
    private final File model;
    private final File partial;

    LocalModelArtifact(Context context) {
        this.context = context;
        dir = new File(context.getNoBackupFilesDir(), "local-model");
        model = new File(dir, FILE);
        partial = new File(dir, FILE + ".part");
    }

    File model() { return model; }
    File cacheDir() { return dir; }
    boolean installed() { return model.isFile() && model.length() == SIZE; }

    void download(Runnable checkCanceled, LongConsumer reportBytes, Runnable verifying) throws IOException {
        prepare();
        HttpsURLConnection connection = openDownload(checkCanceled);
        try (InputStream input = connection.getInputStream()) {
            copy(input, checkCanceled, reportBytes, verifying);
        } finally {
            connection.disconnect();
        }
    }

    void importModel(Uri uri, Runnable checkCanceled, LongConsumer reportBytes, Runnable verifying) throws IOException {
        prepare();
        try (InputStream input = context.getContentResolver().openInputStream(uri)) {
            if (input == null) throw new IOException("无法打开选中的模型文件");
            copy(input, checkCanceled, reportBytes, verifying);
        }
    }

    void deleteModel() throws IOException {
        // 模型与引擎缓存共用独立目录，删除模型时也回收缓存。
        File[] files = dir.listFiles();
        if (files != null) {
            for (File file : files) {
                if (file.isFile() && !file.delete()) throw new IOException("清理模型文件失败");
            }
        }
    }

    private void prepare() throws IOException {
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建模型目录");
        if (partial.exists() && !partial.delete()) throw new IOException("无法清理上次未完成的模型");
        // 首次运行还会生成接近模型大小的 XNNPACK 缓存，预留额外空间给日常记录。
        if (dir.getUsableSpace() < 2 * SIZE + 128L * 1024 * 1024) {
            throw new ModelFileException("空间不足，模型和运行缓存需要预留约 830 MB", "STORAGE");
        }
    }

    private HttpsURLConnection openDownload(Runnable checkCanceled) throws IOException {
        URL url = new URL(URL);
        for (int redirects = 0; redirects <= 5; redirects++) {
            checkCanceled.run();
            String host = url.getHost().toLowerCase(Locale.ROOT);
            if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null ||
                (url.getPort() != -1 && url.getPort() != 443) ||
                (!host.equals("huggingface.co") && !host.endsWith(".huggingface.co") && !host.endsWith(".hf.co"))) {
                throw new IOException("模型地址超出了允许的范围");
            }
            HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
            try {
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(15_000);
                connection.setReadTimeout(15_000);
                connection.setRequestProperty("Accept-Encoding", "identity");
                int status = connection.getResponseCode();
                if (status == 200) return connection;
                if (status < 300 || status >= 400) throw new IOException("模型服务器暂时不可用");
                String location = connection.getHeaderField("Location");
                if (location == null) throw new IOException("模型服务器返回了无效地址");
                url = new URL(url, location);
            } catch (IOException | RuntimeException error) {
                connection.disconnect();
                throw error;
            }
            connection.disconnect();
        }
        throw new IOException("模型服务器重定向次数过多");
    }

    private void copy(InputStream input, Runnable checkCanceled, LongConsumer reportBytes, Runnable verifying) throws IOException {
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("系统缺少 SHA-256 校验能力", e);
        }

        try {
            try (FileOutputStream output = new FileOutputStream(partial)) {
                byte[] buffer = new byte[128 * 1024];
                long bytes = 0;
                long lastUpdate = SystemClock.elapsedRealtime();
                int count;
                while ((count = input.read(buffer)) != -1) {
                    checkCanceled.run();
                    bytes += count;
                    if (bytes > SIZE) throw invalidModel();
                    digest.update(buffer, 0, count);
                    output.write(buffer, 0, count);
                    long now = SystemClock.elapsedRealtime();
                    if (now - lastUpdate >= 200) {
                        reportBytes.accept(bytes);
                        lastUpdate = now;
                    }
                }
                if (bytes != SIZE) throw invalidModel();
                reportBytes.accept(bytes);
                verifying.run();
                checkCanceled.run();
                if (!SHA256.equals(hex(digest.digest()))) throw invalidModel();
                output.getFD().sync();
            }
            checkCanceled.run();
            try {
                Os.rename(partial.getAbsolutePath(), model.getAbsolutePath());
            } catch (ErrnoException e) {
                throw new IOException("模型无法存入应用目录", e);
            }
        } finally {
            // 只清理本次临时文件。已经校验并原子换名的模型不会受影响。
            if (partial.exists()) partial.delete();
        }
    }

    private static ModelFileException invalidModel() {
        return new ModelFileException("模型文件不完整或版本不符，请下载设置页指定的文件", "INTEGRITY");
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            result.append(Character.forDigit((value & 0xff) >>> 4, 16));
            result.append(Character.forDigit(value & 0xf, 16));
        }
        return result.toString();
    }

    static final class ModelFileException extends IOException {
        final String code;
        ModelFileException(String message, String code) {
            super(message);
            this.code = code;
        }
    }
}

