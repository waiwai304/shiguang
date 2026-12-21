package app.shiguang.assistant;

import android.os.Build;
import android.provider.Settings;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.Key;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 套餐用的设备密钥对：一对 P-256 的密钥，私钥留在系统的密钥库里，导不出来。
 *
 * 服务端只认激活过的那台手机，靠的就是它：每个带凭证的请求都要用私钥签名，把应用的数据整个拷走也拿不到私钥。
 * 密钥在第一次用到时生成；卸载、重装或清掉应用数据会连密钥一起删掉（之后重新激活，服务端会认出新公钥）。
 */
@CapacitorPlugin(name = "PlanKey")
public class PlanKeyPlugin extends Plugin {
    private static final String ALIAS = "shiguang.plan.key";
    private static final String STORE = "AndroidKeyStore";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    /** 生成（或取回已有的）一对密钥，回公钥：base64 的 DER（X.509 SPKI） */
    @PluginMethod
    public void publicKey(PluginCall call) {
        worker.execute(() -> {
            try {
                JSObject result = new JSObject();
                result.put("publicKey", Base64.encodeToString(loadOrCreate().getPublic().getEncoded(), Base64.NO_WRAP));
                call.resolve(result);
            } catch (Exception error) {
                call.reject("设备密钥不可用", error);
            }
        });
    }

    /** 对一段文字签名（SHA-256 with ECDSA），回 base64 的 DER 签名 */
    @PluginMethod
    public void sign(PluginCall call) {
        String data = call.getString("data", "");
        worker.execute(() -> {
            try {
                Signature signature = Signature.getInstance("SHA256withECDSA");
                signature.initSign(loadOrCreate().getPrivate());
                signature.update(data.getBytes(StandardCharsets.UTF_8));
                JSObject result = new JSObject();
                result.put("signature", Base64.encodeToString(signature.sign(), Base64.NO_WRAP));
                call.resolve(result);
            } catch (Exception error) {
                call.reject("签名失败", error);
            }
        });
    }

    /** 系统给这台应用的设备编号（ANDROID_ID）：应用重装它也不变，卡密重装后不用解绑就能重新激活。
     *  从 Android 8 起每个应用一份，恢复出厂才会变 */
    @PluginMethod
    public void deviceId(PluginCall call) {
        String id = Settings.Secure.ANDROID_ID;
        JSObject result = new JSObject();
        result.put("deviceId", id == null ? "" : id);
        call.resolve(result);
    }

    /** 取这对密钥；没有就生成一对。能放进 StrongBox（单独的安全芯片）就放，放不进去用普通的 */
    private java.security.KeyPair loadOrCreate() throws Exception {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        Key key = store.getKey(ALIAS, null);
        if (key instanceof PrivateKey) {
            PublicKey publicKey = store.getCertificate(ALIAS).getPublicKey();
            return new java.security.KeyPair(publicKey, (PrivateKey) key);
        }
        return generate(true);
    }

    private java.security.KeyPair generate(boolean tryStrongBox) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE);
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256);
        if (tryStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setIsStrongBoxBacked(true);
        }
        generator.initialize(builder.build());
        try {
            return generator.generateKeyPair();
        } catch (Exception error) {
            // 这台手机没有 StrongBox（或者已经被别的应用占满）：换普通的密钥库再试一次
            if (!tryStrongBox) throw error;
            deleteKey();
            return generate(false);
        }
    }

    private void deleteKey() {
        try {
            KeyStore store = KeyStore.getInstance(STORE);
            store.load(null);
            store.deleteEntry(ALIAS);
        } catch (Exception ignored) {
            // 删不掉也继续：下面生成时会报错，交给上面处理
        }
    }
}
