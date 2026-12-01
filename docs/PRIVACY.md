# سياسة الخصوصية · Privacy policy

<div dir="rtl">

جَرد يفحص ملفاتك على جهازك. ما عنده حساب، وما عنده إعلانات، وما فيه أي تتبّع.

## اللي بنقرأه
- أسماء الملفات والمجلدات وأحجامها وتواريخها، لنحسب وين راحت المساحة.
- محتوى الملفات المتشابهة في الحجم، وبس لما تطلب كشف المكررات. والصور، وبس لما تطلب كشف الصور المتشابهة. هاي المقارنة بتصير على جهازك وما بنحفظ المحتوى.
- قراءات الجهاز: الأقراص والبطارية والذاكرة والتطبيقات المثبتة وصلاحياتها.

## وين بتضل
على جهازك فقط. نتائج الفحص محفوظة محلياً لتفتح بدون فحص جديد، وتقدر تمسحها أو توقف حفظها من الإعدادات.

## متى بيطلع شي من جهازك
- **الفحص والتنظيف والبحث المحلي (ويندوز وأندرويد):** تعمل محلياً على جهازك بدون إرسال أي بيانات أو نتائج فحص. إذا شاركت تقريراً، أنت ترسله بنفسك من تطبيق آخر.
- **الوكيل الذكي (Google Gemini اختياري):** معطّل حتى تضيف مفتاح Gemini API الخاص بك وترسل طلباً؛ عندها تُرسل محادثة الوكيل فقط إلى واجهة Google Gemini عبر اتصال مشفر (`x-goog-api-key`).
- **البحث عن التحديثات على الكمبيوتر:** مغلق حتى توافق. لما تفعّله، نقرأ رقم آخر إصدار من GitHub. ما بنرسل بيانات عن جهازك، وGitHub بيشوف عنوان IP كأي اتصال.
- **VirusTotal على الكمبيوتر:** مغلق حتى تفعّله بمفتاحك. بنرسل بصمة الملف اللي بتختاره، مش الملف نفسه.
- **ملف التشخيص:** ما بينرسل لحاله. بتشوفه أول، وبتبعته بنفسك إذا بدك. ما فيه أسماء ملفاتك ولا محتواها ولا مفتاح التفعيل.

## التفعيل
ملف التفعيل مربوط برمز جهاز محسوب من معرّف الجهاز بطريقة ما بتكشف المعرّف. الرمز ما بيطلع إلا إذا أنت بعته للبائع.

## إزالة بياناتك
عند إزالة البرنامج على الكمبيوتر بنسألك عن النتائج والحجر والتفعيل. على أندرويد، إزالة التطبيق بتمسح بياناته، وعلى الحجر المؤقت أن يُفرَّغ قبلها إذا فيه ملفات، لأنه في مجلد على التخزين المشترك.

## التواصل
[صفحة المشاكل على GitHub](https://github.com/mahmoudteirdev/jard/issues). صفحة المشاكل عامة، فما تكتب فيها معلومات خاصة.

</div>

---

Jard scans your files on your own device. It has no accounts, no ads and no tracking.

**What it reads.** File and folder names, sizes and dates, to work out where the space went. The contents of same-size files only when you ask to find duplicates, and photos only when you ask to find similar ones; that comparison happens on your device and the contents aren't kept. Device readings: disks, battery, memory, and installed apps with their permissions.

**Where it stays.** On your device. Results are saved locally so they open without a new scan, and you can erase them or turn saving off in Settings.

**When anything leaves your device.**

- **Local scans, cleaning, and on-device search (Windows & Android):** stay offline on your device. Scan results and file inventories are never sent anywhere. If you share a report, you send it yourself from another app.
- **AI Agent (Google Gemini, optional):** off until you provide your own Google Gemini API key and send a prompt; only your agent messages/tool results are sent to the Google Gemini API (`x-goog-api-key`).
- **Update checks on the computer:** off until you agree. When on, it reads the latest version number from GitHub. No data about your device is sent, and GitHub sees an IP address as with any connection.
- **VirusTotal on the computer:** off until you turn it on with your own key. It sends the fingerprint of the file you choose, not the file.
- **The diagnostic file:** never sent by itself. You read it first and send it yourself if you want to. It holds no file names, no contents and no activation key.

**Activation.** An activation file is tied to a device code, made from the device's ID in a way that doesn't reveal the ID. The code only leaves your device if you send it to the seller.

**Removing your data.** Uninstalling on the computer asks about results, quarantine and activation. On Android, uninstalling erases the app's data; empty the quarantine first if it holds files, because it lives in a folder on shared storage.

**Contact.** [Issues on GitHub](https://github.com/mahmoudteirdev/jard/issues). That page is public, so don't put private details there.
