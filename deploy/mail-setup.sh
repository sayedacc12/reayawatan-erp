#!/usr/bin/env bash
# تفعيل البريد الصادر لرعاية وطن عبر Zoho Mail (smtppro.zoho.com، المنفذ 465 SSL)، أو أي مزود SMTP آخر.
#   bash deploy/mail-setup.sh
# يطلب البريد وكلمة مرور التطبيق (لا تظهر على الشاشة)، ويحفظهما في ملف .env على السيرفر فقط،
# ثم يعيد تشغيل الخادم الخلفي. لا ترسل كلمة مرور التطبيق لأي أحد ولا تضعها في GitHub.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "لم أجد ملف .env. شغّل أولًا: bash deploy/setup.sh"
  exit 1
fi

current_user="$(grep -E '^SMTP_USER=' .env | cut -d= -f2- || true)"
# الصندوق المعتمد الموجود فعلًا في Zoho. لا تكتب صندوقًا لم يُنشأ بعد (مثل no-reply@) لأن Zoho سيرفض الدخول
default_user="${current_user:-info@reayawatan.com}"

echo
echo "== تفعيل البريد الصادر لرعاية وطن =="
read -r -p "البريد المرسل [${default_user}]: " MAIL_USER
MAIL_USER="${MAIL_USER:-$default_user}"
MAIL_USER="$(echo "$MAIL_USER" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
if ! [[ "$MAIL_USER" =~ ^[^@]+@[^@]+\.[^@]+$ ]]; then echo "البريد غير صحيح"; exit 1; fi

echo "الصق كلمة مرور التطبيق لهذا الصندوق (Zoho: My Account ← Security ← App Passwords)."
echo "ليست كلمة مرور الدخول العادية. لن تظهر أثناء الكتابة، ثم اضغط Enter:"
read -r -s APP_PASS
echo
APP_PASS="$(echo "$APP_PASS" | tr -d '[:space:]')"
if [ "${#APP_PASS}" -lt 8 ]; then
  echo "كلمة مرور التطبيق قصيرة. انسخها كاملة كما أعطاك مزود البريد."
  exit 1
fi

# Zoho: الحسابات المدفوعة بدومين خاص (مثل Mail Lite لرعاية وطن) تستخدم smtppro.zoho.com، أما smtp.zoho.com فللحسابات الشخصية والمجانية
if [[ "$MAIL_USER" == *@reayawatan.com ]]; then HOST=smtppro.zoho.com
elif [[ "$MAIL_USER" == *@gmail.com || "$MAIL_USER" == *@googlemail.com ]]; then HOST=smtp.gmail.com
else
  read -r -p "خادم SMTP (مثل smtppro.zoho.com): " HOST
fi

set_env() {
  local key="$1" val="$2" tmp
  tmp="$(mktemp)"
  grep -v -E "^${key}=" .env > "$tmp" || true
  printf '%s=%s\n' "$key" "$val" >> "$tmp"
  cat "$tmp" > .env
  rm -f "$tmp"
}
set_env SMTP_HOST "$HOST"
set_env SMTP_PORT 465
set_env SMTP_USER "$MAIL_USER"
set_env SMTP_PASS "$APP_PASS"
set_env MAIL_FROM "$MAIL_USER"
chmod 600 .env
unset APP_PASS

DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="sudo docker"
DC() { $DOCKER compose -p rw -f docker-compose.yml -f deploy/compose.prod.yml "$@"; }
echo "جارٍ إعادة تشغيل الخادم..."
DC up -d rw-backend >/dev/null

# تجربة الدخول إلى خادم البريد من داخل الخادم نفسه (بالإعدادات التي حُفظت للتو، دون إظهار كلمة المرور)
echo "جارٍ التحقق من الدخول إلى ${HOST}..."
VERIFY='const n=require("nodemailer");const e=process.env;const p=Number(e.SMTP_PORT)||465;
n.createTransport({host:e.SMTP_HOST,port:p,secure:p===465,auth:{user:e.SMTP_USER,pass:(e.SMTP_PASS||"").replace(/\s+/g,"")},connectionTimeout:20000})
.verify().then(()=>{console.log("OK");process.exit(0)},(x)=>{console.log((x.responseCode||x.code||"")+" "+String(x.message||x).slice(0,200));process.exit(1)});'
result=""
for _ in $(seq 1 12); do
  if result="$(DC exec -T rw-backend node -e "$VERIFY" 2>&1)"; then break; fi
  case "$result" in *"is not running"*|*"not found"*|*"No such"*) sleep 5 ;; *) break ;; esac
done

echo
echo "=============================================="
if [ "$result" = "OK" ]; then
  echo " ✅ البريد يعمل: دخل النظام إلى ${HOST} بالصندوق ${MAIL_USER}"
  echo " الآن من النظام: الموقع ← البريد الإلكتروني ← «إرسال رسالة تجريبية»"
else
  echo " ✘ حُفظت الإعدادات لكن خادم البريد رفض الدخول أو تعذر الاتصال:"
  echo "   ${result}"
  case "$result" in
    *535*|*EAUTH*|*uthenticat*) echo "   السبب الأرجح: كلمة مرور التطبيق غير صحيحة، أو أُنشئت لصندوق آخر، أو كتبت كلمة مرور الدخول العادية."
                                echo "   أنشئ كلمة مرور تطبيق جديدة للصندوق ${MAIL_USER} ثم أعد تشغيل هذا الأمر." ;;
    *ETIMEDOUT*|*ECONNECTION*|*ESOCKET*|*EDNS*) echo "   السبب الأرجح: السيرفر لا يصل إلى ${HOST} على المنفذ 465." ;;
  esac
fi
echo "=============================================="
