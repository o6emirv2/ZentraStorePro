# ZENTRA STORE — Render ENV başvuru belgesi

Bu belge, kaynak kodun **çalışma anında okuduğu bütün ortam değişkenlerini** listeler.
Liste; `process.env.X`, `process.env[...]` ile dinamik erişimler, `source.X` / `env.X`
biçimindeki dolaylı erişimler ve `server/config/env.js` içindeki türetilmiş değerler
taranarak çıkarılmıştır. Bu depo herkese açıktır: burada **hiçbir gizli değer yoktur**.
Gizli değerleri yalnızca Render > Environment bölümüne girin.

## Mimari

| Bileşen | Adres | Barındırma |
|---|---|---|
| Mağaza ve yönetim sayfaları (statik) | `https://zentrastore.com.tr` | GitHub Pages (`CNAME`) |
| API, webhook'lar, arka plan işçileri | `https://zentrastorepro.onrender.com` | Render Web Service |

Tarayıcı önce aynı kökenden `/api/public/runtime-config` dener, ardından
`<meta name="zentra-api-origin">` değerindeki Render adresine bağlanır.

## Render servis ayarları

| Ayar | Değer |
|---|---|
| Build Command | `npm ci --omit=dev --ignore-scripts --no-fund && npm run build` |
| Start Command | `node server.js` |
| Health Check Path | `/readyz` |
| Node sürümü | `package.json` → `engines.node: 24.x` (Render otomatik seçer) |
| Auto-Deploy | `main` dalı |

`npm run build` regresyon testlerini çalıştırır ve `validation-evidence.json` dosyasını
o derlemenin kaynak özetiyle yeniden yazar. `/readyz`, çalışan kaynağın bu kanıtla
eşleşmesini ister; kanıt üretilemezse dağıtım sağlık kontrolünden geçmez.

---

## 1. Zorunlu değişkenler

Bunlardan biri eksik veya geçersizse `/readyz` 503 döner (dağıtım başarısız olur) ya da
yönetici kapısı / şifreli teslimat güvenli biçimde kapalı kalır.

| Değişken | Görev | Format | Değer / temin yöntemi |
|---|---|---|---|
| `NODE_ENV` | Üretim modu: HTTPS zorunluluğu, `__Host-` çerezleri, HSTS, Host izin listesi | `production` | Sabit |
| `FIREBASE_KEY` | Firebase Admin SDK hizmet hesabı (Firestore, Auth) | Hizmet hesabı JSON'u (tek satır) veya base64 | Firebase Console → Proje ayarları → Hizmet hesapları → *Yeni özel anahtar oluştur*. `project_id`, `PUBLIC_FIREBASE_CONFIG.projectId` ile aynı olmalı |
| `PUBLIC_FIREBASE_CONFIG` | Tarayıcıya verilen web yapılandırması; 3. aşamada şifre doğrulaması için `apiKey` | Tek satır JSON: `apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId, measurementId` | Firebase Console → Proje ayarları → Genel → Web uygulaması. Gizli değildir |
| `PUBLIC_BACKEND_ORIGIN` | API servisinin kendi adresi: Host izin listesi, CORS, CSP, e-posta abonelik bağlantıları | https kökeni (yol yok) | `https://zentrastorepro.onrender.com` |
| `PUBLIC_API_BASE` | İstemcilere bildirilen API tabanı | https kökeni | `https://zentrastorepro.onrender.com` |
| `PUBLIC_BASE_URL` | Mağazanın genel adresi (e-posta bağlantıları, SEO) | https kökeni | `https://zentrastore.com.tr` |
| `CANONICAL_ORIGIN` | Kanonik adres; Render'daki `/admin/` buraya yönlendirilir | https kökeni | `https://zentrastore.com.tr` |
| `ALLOWED_ORIGINS` | Ek izinli kökenler (yukarıdaki dört adres otomatik eklenir) | Virgülle ayrılmış https kökenleri | `https://www.zentrastore.com.tr` |
| `ADMIN_EMAILS` | **1. aşama**: sistem sahibi yönetici e-postası | Tam olarak 1 e-posta | Firebase Auth'taki yönetici hesabının doğrulanmış e-postası |
| `ADMIN_UIDS` | **2. aşama**: sistem sahibi Firebase UID | Tam olarak 1 UID | Firebase Console → Authentication → Kullanıcılar |
| `ADMIN_GATE_FOUR_SALT_HEX` | **4. aşama** anahtarının scrypt tuzu | 64 hex | `npm run security:generate` |
| `ADMIN_GATE_FOUR_HASH_HEX` | **4. aşama** anahtarının scrypt özeti (N=16384, r=8, p=1) | 64 hex | `npm run security:generate` |
| `ADMIN_GATE_FIVE_SALT_HEX` | **5. aşama** anahtarının scrypt tuzu | 64 hex | `npm run security:generate` |
| `ADMIN_GATE_FIVE_HASH_HEX` | **5. aşama** anahtarının scrypt özeti | 64 hex | `npm run security:generate` |
| `ADMIN_GATE_SIGNING_SECRET` | Kök anahtar (HKDF): aşama biletleri (AES-GCM), yönetici çerezleri, işlem onayları, e-posta abonelik/alıcı anahtarları, cihaz çerezleri | ≥ 64 karakter rastgele | `npm run security:generate` |
| `ADMIN_TOTP_MODE` | **6. aşama** zorunluluğu | `required` \| `optional` \| `off` (üretim varsayılanı `required`) | `required` |
| `ADMIN_TOTP_SECRET_BASE32` | **6. aşama**: Google Authenticator anahtarı (RFC 6238, SHA1, 6 hane, 30 sn) | Base32, 26–128 karakter | `npm run security:generate` |
| `STORE_KEY_ACTIVE_KEY_ID` | Şifreli stok kasasında yeni kayıtların anahtar kimliği | `^[a-z0-9][a-z0-9._-]{1,63}$` | Mevcut stok varsa **eski değer**; yoksa `security:generate` |
| `STORE_KEY_ENCRYPTION_SECRET` | Stok/lisans anahtarlarının AES-256-GCM şifrelemesi | ≥ 64 karakter, yüksek entropi | Mevcut stok varsa **eski değer**; yoksa `security:generate` |
| `STORE_KEY_FINGERPRINT_SECRET` | Stok anahtarlarının HMAC parmak izi (mükerrer kontrolü); şifreleme anahtarından farklı olmalı | ≥ 64 karakter | Mevcut stok varsa **eski değer**; yoksa `security:generate` |
| `RATE_LIMIT_STORE` | Deneme sınırı durumunun deposu. `memory`: tek örnekte istek başına Firestore yazması yok (önerilen); `firestore`: birden çok örnek için | `memory` \| `firestore` | `memory` |
| `ADMIN_TRANSIENT_STORE` | Yönetici oturum/nonce durumunun deposu | `firestore` \| `memory` | `firestore` |
| `RESEND_API_KEY` | Kayıt doğrulama kodu, şifre yenileme ve bildirim e-postaları (yoksa kayıt tamamlanamaz) | `re_...` | resend.com → API Keys (Sending access, `zentrastore.com.tr` alanı) |

### Altı aşamalı yönetici doğrulaması

| Aşama | Doğrulama | Kaynak |
|---|---|---|
| 1 | Aktif oturumun e-postası | `ADMIN_EMAILS` (sistem sahibi) veya Firestore `adminUsers` (yetkili personel) |
| 2 | Aktif oturumun Firebase UID'i | `ADMIN_UIDS` |
| 3 | Aktif hesap şifresi | Firebase Auth (Identity Toolkit `signInWithPassword`, UID/e-posta eşleşmesiyle) |
| 4 | Birinci özel güvenlik anahtarı | `ADMIN_GATE_FOUR_*` (scrypt, sabit zamanlı karşılaştırma) |
| 5 | İkinci özel güvenlik anahtarı | `ADMIN_GATE_FIVE_*` |
| 6 | Google Authenticator kodu | `ADMIN_TOTP_SECRET_BASE32` (tekrar oynatma koruması Firestore'da) |

Açık 4./5. aşama anahtarları **hiçbir yerde saklanmaz**; Render'da yalnızca tuz ve özet bulunur.
`ADMIN_TOTP_SECRET_BASE32` değiştirildiğinde: eski Authenticator anahtarı çalışmaz, önceki
ENV anahtarıyla kaydedilmiş kişisel doğrulayıcılar yok sayılır ve açık yönetici oturumları
kapanır (kimlik bilgisi revizyonu değişir).

---

## 2. Önerilen değişkenler

| Değişken | Görev | Format | Değer / temin yöntemi |
|---|---|---|---|
| `SECURITY_CSP_STRICT` | Sıkı Content-Security-Policy | `1` (yalnızca `0` kapatır) | `1` |
| `EMAIL_NOTIFICATIONS_ENABLED` | E-posta gönderimini açar | `true` \| `false` (boşsa açık) | `true` |
| `RESEND_WEBHOOK_SECRET` | Resend teslim olaylarının (bounce/complaint) Svix imza doğrulaması | `whsec_...` | Resend → Webhooks → endpoint: `https://zentrastorepro.onrender.com/api/webhooks/resend` → Signing secret |
| `ADMIN_TOTP_ENCRYPTION_KEY` | Kişisel doğrulayıcı kasasının (CLI: `node scripts/manage-admin-factor.cjs`) AES-256-GCM anahtarı | 64 hex | `npm run security:generate` |
| `NOTIFICATION_DISPATCH_SECRET` | `POST /internal/notifications/dispatch` için Bearer anahtarı (harici zamanlayıcı) | ≥ 32 karakter | `npm run security:generate` veya Render *Generate* |
| `FIRESTORE_AUTO_CREATE_INDEXES` | Eksik Firestore bileşik dizinlerini otomatik oluşturur (yalnızca oluşturur, silmez) | `true` \| `false` | `true`. `FIREBASE_KEY` hizmet hesabına Google Cloud IAM'de **Cloud Datastore Index Admin** rolü verilmelidir. İzin yoksa günlüğe eksik izni (`datastore.indexes.create`) yazar ve rol eklenene kadar 2, 4, 8, sonra 15 dakikada bir yeniden dener (en fazla 24 saat; yeniden başlatma gerekmez). İlerleme `firestore.indexes` `PROVISIONING` satırlarıyla, bitiş `READY` satırıyla görünür |
| `WORKER_IDLE_POLL_MS` | Arka plan işçilerinin boştayken Firestore'u yoklama aralığı (iş eklenince hemen uyanırlar) | Tam sayı ms | `300000` |
| `TELEGRAM_NOTIFICATIONS_ENABLED` | Telegram sipariş bildirimleri | `true` \| `false` | `false` |
| `HILEHANEM_PURCHASING_ENABLED` | Tedarikçiden otomatik satın alma | `true` \| `false` | `false` |

---

## 3. Özellik bazlı (isteğe bağlı) değişkenler

Yalnızca ilgili özellik kullanılacaksa ekleyin; boş bırakılması güvenli varsayılana döner.

| Değişken | Görev | Format | Temin yöntemi |
|---|---|---|---|
| `RESEND_REPLY_TO` | E-postalarda yanıt adresi | E-posta | İsteğe bağlı |
| `FIREBASE_SERVER_API_KEY` | 3. aşama şifre doğrulamasında ayrı sunucu API anahtarı (web anahtarı HTTP referrer ile kısıtlıysa zorunlu) | Google API anahtarı | GCP Console → API'ler → Kimlik bilgileri; yalnızca *Identity Toolkit API* ile sınırlayın |
| `PUBLIC_FIREBASE_API_KEY`, `PUBLIC_FIREBASE_AUTH_DOMAIN`, `PUBLIC_FIREBASE_PROJECT_ID`, `PUBLIC_FIREBASE_STORAGE_BUCKET`, `PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `PUBLIC_FIREBASE_APP_ID`, `PUBLIC_FIREBASE_MEASUREMENT_ID` | `PUBLIC_FIREBASE_CONFIG` alanlarını tek tek ezer | Metin | Gerekmez (JSON kullanılıyorsa) |
| `STORE_KEY_DECRYPTION_KEYS_JSON` | Anahtar rotasyonunda eski stok anahtarları (yalnızca çözme) | JSON: `{"eski-kimlik":"eski-sir"}` | Eski `STORE_KEY_*` değerleri |
| `STORE_KEY_PREVIOUS_FINGERPRINT_SECRETS` | Parmak izi anahtarı değiştiyse eski anahtar(lar): eski stok satılabilir kalır ve mükerrer kontrolüne katılır | ≥ 64 karakter; birden fazlaysa virgülle ayrılır | Önceki `STORE_KEY_FINGERPRINT_SECRET` |
| `ADMIN_TOTP_PREVIOUS_ENCRYPTION_KEY` | Kasa anahtarı rotasyonunda önceki anahtar | 64 hex | Önceki `ADMIN_TOTP_ENCRYPTION_KEY` |
| `ADMIN_TOTP_PERSONAL_ONLY` | Yalnızca kişisel doğrulayıcı kabul edilir (ENV anahtarı devre dışı) | `true` \| `false` | Varsayılan `false` |
| `ADMIN_GATE_PREVIOUS_SIGNING_SECRET` | İmza anahtarı rotasyonunda geçiş süresince eski anahtar | ≥ 64 karakter | Önceki `ADMIN_GATE_SIGNING_SECRET` |
| `ADMIN_GATE_PREVIOUS_VALID_UNTIL` | Eski imza anahtarının geçerlilik sonu (oturum süresini aşamaz) | ISO 8601 tarih | Rotasyon anı + oturum süresi |
| `ADMIN_SECURITY_MIN_SCORE` | Yönetici güvenlik skoru eşiği | 86–100 (varsayılan 90) | İsteğe bağlı |
| `ADMIN_SESSION_TTL_MINUTES` | Yönetici oturum süresi | 15–720 (varsayılan 120) | İsteğe bağlı |
| `SENSITIVE_ACTION_RECENT_AUTH_SECONDS` | Hassas işlemlerde "yakın zamanda giriş" penceresi | 60–600 (varsayılan 180) | İsteğe bağlı |
| `TELEGRAM_BOT_TOKEN` | Telegram bot belirteci | `123456:ABC...` | @BotFather |
| `TELEGRAM_ADMIN_CHAT_ID` | Bildirim sohbet kimliği | Sayı (grup için `-` ile) | Telegram |
| `HILEHANEM_API_BASE_URL` | Tedarikçi API tabanı | `https://*.hilehanem.com` | Tedarikçi paneli |
| `HILEHANEM_API_KEY` | Tedarikçi API anahtarı | `hh_...` | Tedarikçi paneli |
| `HILEHANEM_CONTRACT_FILE` | Tedarikçi API sözleşme dosyasının yolu | Dosya yolu (Render *Secret Files* → `/etc/secrets/<ad>`) | Tedarikçi dokümantasyonu |
| `HILEHANEM_PRODUCT_MAPPINGS` | Ürün/paket eşleştirmeleri | JSON dizi (en fazla 200) | Yönetici |
| `ACCOUNT_BLOCKLIST_KEY` | Kalıcı üye engeli (e-posta HMAC). Firebase Functions gizli değeriyle **aynı** olmalı | ≥ 32 bayt | Functions dağıtılmışsa Secret Manager'daki mevcut değer; değilse `security:generate` + `firebase functions:secrets:set ACCOUNT_BLOCKLIST_KEY` |
| `ACCOUNT_BLOCKING_CREATE_URL` | `storeBeforeCreate` engelleme fonksiyonu adresi | `https://...cloudfunctions.net/storeBeforeCreate` veya `run.app` | `firebase deploy --only functions` çıktısı |
| `ACCOUNT_BLOCKING_SIGNIN_URL` | `storeBeforeSignIn` engelleme fonksiyonu adresi | Aynı format | Aynı |
| `FIRESTORE_BACKUP_BUCKET` | Firestore dışa aktarma kovası | GCS kova adı | GCP Console |
| `FIRESTORE_BACKUP_PITR` | Tutarlı anlık görüntü (PITR açık) | `true` \| `false` | GCP Firestore ayarı |
| `FIRESTORE_RESTORE_TEST_PROJECT` | Geri yükleme tatbikatı projesi (üretimden farklı) | GCP proje kimliği | GCP Console |
| `FIRESTORE_RESTORE_DATABASE` | Tatbikat veritabanı | `zentra-drill-...` | GCP Console |
| `AUDIT_RETENTION_DAYS` | Operasyonel denetim kayıtlarının saklama süresi | 90–36500 (varsayılan 90) | İsteğe bağlı |
| `RECOVERY_RETENTION_DAYS` | Kurtarma kasası saklama süresi | 1–3650 (varsayılan 30) | İsteğe bağlı |
| `SECURITY_AUDIT_PUBLIC_KEY` | İmzalı üretim denetim kanıtlarını doğrulayan Ed25519 açık anahtarı | PEM (`\n` kaçışlı) | `scripts/import-production-evidence.cjs` ile kullanılan anahtar çifti |
| `SHOPIER_READ_TOKEN`, `SHOPIER_SHOP_NAME` | Yönetim panelinde salt-okunur Shopier bağlantı tanılaması | Metin | Shopier paneli |
| `RENDER_DIAGNOSTICS_TOKEN` | Salt-okunur Render bağlantı tanılaması | Render API anahtarı | **Önerilmez**: Render API anahtarları hesap genelinde yetkilidir |

---

## 4. Render'ın otomatik tanımladığı değişkenler (elle eklemeyin)

`PORT`, `RENDER`, `RENDER_EXTERNAL_URL`, `RENDER_GIT_COMMIT`, `RENDER_SERVICE_ID`.
`RENDER_EXTERNAL_URL`, `PUBLIC_BACKEND_ORIGIN` boşsa servis kökeni olarak kullanılır.

## 5. Render'a eklenmeyecek değişkenler

* **Yerel test araçları:** `CHROMIUM_EXECUTABLE_PATH`, `CHROMIUM_LIBRARY_PATH`, `PLAYWRIGHT_MODULE`,
  `ADMIN_BROWSER_OUTPUT`, `GBOX_BROWSER_OUTPUT`, `MEDIA_BROWSER_OUTPUT`, `MOBILE_BROWSER_OUTPUT`,
  `MODERNIZATION_BROWSER_OUTPUT`, `STOREFRONT_BROWSER_OUTPUT`, `ZENTRA_BROWSER_OUTPUT`,
  `FIRESTORE_EMULATOR_HOST`, `GCLOUD_PROJECT`.
* **Yerel geri yükleme doğrulaması:** `RESTORE_FIREBASE_KEY`, `RESTORE_PROJECT_ID`, `RECOVERY_SOURCE_PROJECT`.
* **Firebase Secret Manager (Functions):** `ACCOUNT_BLOCKLIST_KEY` (Render'daki değerle aynı).

## 6. Kaldırılan / artık okunmayan değişkenler

Bu sürüm aşağıdakileri **yok sayar**; Render'da varsa silin. Sunucu açılışta yalnızca adlarını
`CONFIGURATION_OBSOLETE_VARIABLES` olarak günlüğe yazar; `npm run check:config` çıktısında
`obsoleteVariables` alanında görünür.

`FIREBASE_SERVICE_ACCOUNT_JSON`, `GOOGLE_SERVICE_ACCOUNT_JSON` (→ `FIREBASE_KEY`),
`FIREBASE_WEB_CONFIG`, `FIREBASE_CONFIG` (→ `PUBLIC_FIREBASE_CONFIG`),
`FIREBASE_WEB_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`,
`FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID`, `FIREBASE_MEASUREMENT_ID` (→ `PUBLIC_FIREBASE_*`),
`FIREBASE_AUTH_API_KEY` (→ `FIREBASE_SERVER_API_KEY`),
`RESEND_FROM`, `RESEND_SENDING_DOMAIN` (gönderici sabit: `ZENTRA STORE <bildirim@zentrastore.com.tr>`),
`APP_CHECK_MODE`, `PUBLIC_FIREBASE_APP_CHECK_SITE_KEY` (Firebase App Check / reCAPTCHA bu sistemden tamamen kaldırıldı).

---

## 7. Gizli değerlerin güvenli üretimi

```bash
npm ci
npm run security:generate -- ~/zentra-render-secrets
```

Çıktı (izin `0600`, üzerine yazmaz, ekrana basmaz):

* `~/zentra-render-secrets.env` → Render > Environment > **Add from .env**
* `~/zentra-render-secrets-admin-keys.txt` → açık 4./5. aşama anahtarları ve Authenticator
  kurulum anahtarı (Render'a girilmez; çevrimdışı saklayın)

Yalnızca kendi seçtiğiniz 4./5. aşama anahtarlarını özetlemek için: `npm run admin:passwords`.
Kişisel doğrulayıcı rotasyonu/kurtarma: `node scripts/manage-admin-factor.cjs rotate|recover|finish <uid>`.

## 8. Rotasyon ve veri uyarıları

* **`STORE_KEY_*`**: Firestore'da şifreli stok varken yeni bir şifreleme anahtarı, eski kayıtları
  açamaz (`STORE_KEY_DECRYPTION_KEY_MISSING`). Eski değerleri kullanın veya eski anahtarı
  `STORE_KEY_DECRYPTION_KEYS_JSON` içinde kalıcı olarak tutun (teslim edilmiş kayıtlar yeniden
  şifrelenmez). Parmak izi anahtarı değişirse eskisini `STORE_KEY_PREVIOUS_FINGERPRINT_SECRETS`
  içinde tutun; aksi halde eski stok satışta `STORE_STOCK_CONFLICT` ile durur ve mükerrer kontrolü
  eski stoğu görmez. Admin → Stok Kasası'ndaki anahtar kartı eksik anahtarı adıyla gösterir.
* **`ADMIN_GATE_SIGNING_SECRET`**: Değişirse yönetici oturumları, işlem onayları, gönderilmiş
  e-postalardaki abonelik iptal bağlantıları ve cihaz çerezleri geçersiz olur (müşteriler bir
  kez "yeni cihaz" bildirimi alabilir).
* **`ADMIN_TOTP_SECRET_BASE32`**: Değişirse eski Authenticator kaydını silip yenisini ekleyin.
* **`ACCOUNT_BLOCKLIST_KEY`**: Firebase Functions'taki değerle farklıysa kayıt/giriş engelleme
  fonksiyonları `REGISTRATION_CONTROL_UNAVAILABLE` ile kayıtları reddeder.

## 9. Dış servis ayarları (kod dışı)

| Servis | Yapılacak |
|---|---|
| Resend | Webhook endpoint: `https://zentrastorepro.onrender.com/api/webhooks/resend`; olaylar: `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.failed`, `email.bounced`, `email.suppressed`, `email.complained`. Gönderim alanı `zentrastore.com.tr` doğrulanmış olmalı |
| Firebase Authentication | *Authorized domains*: `zentrastore.com.tr`, `www.zentrastore.com.tr`, `zentrastorepro.onrender.com` |
| Firebase App Check | **Kullanılmıyor.** Uygulama kaydı gerekmez. App Check > *APIs* sekmesinde Authentication ve Cloud Firestore **Enforced** olmamalıdır (Enforced ise Firebase girişleri reddeder) |
| Harici zamanlayıcı (isteğe bağlı) | `POST https://zentrastorepro.onrender.com/internal/notifications/dispatch`, başlık `Authorization: Bearer <NOTIFICATION_DISPATCH_SECRET>` |
| Firestore | `firestore.rules` ve `firestore.indexes.json` dosyalarını `firebase deploy --only firestore` ile yayımlayın |
| Render özel alan adı (ileride) | Eklenen alanı `ALLOWED_ORIGINS` listesine ekleyin |
