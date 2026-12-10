# ตั้งค่า "ส่งสรุปเข้าไลน์" (R633)

ทำครั้งเดียว ใช้เวลาประมาณ 15 นาที ทุก Token วางใน Supabase เองเท่านั้น ห้ามส่งในแชท

## 1. สร้างตาราง (Supabase > SQL Editor)
1. ถ้ายังไม่เคยรัน ให้รัน `permissions.sql` ก่อน (ระบบสิทธิ์ผู้ใช้)
2. New query > วางทั้งไฟล์ `line.sql` > Run

## 2. ติดตั้ง 2 ฟังก์ชัน (Supabase > Edge Functions > Deploy a new function > Via Editor)
| ชื่อฟังก์ชัน | โค้ด | Verify JWT |
|---|---|---|
| `line-webhook` | `functions/line-webhook/index.ts` | **ปิด** (LINE ส่ง JWT ไม่ได้ · ตรวจลายเซ็น LINE แทน) |
| `line-send` | `functions/line-send/index.ts` | **เปิด** (ค่าเริ่มต้น · คนที่ล็อกอิน AdPilot เท่านั้นที่ส่งได้) |

วางโค้ดแทนตัวอย่างทั้งหมด > Deploy · ปิด Verify JWT ได้ที่หน้า Details ของ line-webhook

## 3. ใส่ความลับ (Edge Functions > Secrets > Add new secret)
- `LINE_CHANNEL_SECRET` = Channel secret (LINE Developers > Basic settings · ควรกด Issue ใหม่ก่อน)
- `LINE_CHANNEL_TOKEN` = Channel access token (long-lived) (LINE Developers > Messaging API)

## 4. ต่อ LINE เข้ากับ Supabase (developers.line.biz > Channel > Messaging API)
1. Webhook URL = `https://<project-ref>.supabase.co/functions/v1/line-webhook` > Update > กด **Verify** ต้องขึ้น Success
2. เปิด **Use webhook**
3. LINE OA Manager > ตั้งค่า > การตอบกลับ > เปิด Webhook · ปิดข้อความตอบกลับอัตโนมัติ

## 5. เชิญบอทเข้ากลุ่ม
เชิญบัญชี LINE OA เข้ากลุ่มไลน์ที่ต้องการรับรายงาน ระบบบันทึกกลุ่มให้เอง (ถ้าบอทอยู่ในกลุ่มก่อนข้อ 4 ให้พิมพ์อะไรก็ได้ในกลุ่ม 1 ครั้ง)

## 6. ใช้งาน
AdPilot > ล็อกอิน Google > แดชบอร์ด > ปุ่ม **ส่งเข้าไลน์** (หัวหน้า) > เลือกช่วง (วันล่าสุด / 7 วัน / ทั้งช่วง) > เลือกกลุ่ม > ส่งเข้าไลน์

ข้อจำกัด: ส่งได้คนละไม่เกิน 20 ครั้งต่อชั่วโมง · โควตา LINE OA ฟรีนับตามจำนวนสมาชิกในกลุ่ม (ดูได้ที่ท้ายหน้าต่างส่ง)

## แก้ปัญหา
- "ยังไม่ได้ติดตั้งตัวส่ง line-send" → ทำข้อ 2
- "LINE_CHANNEL_TOKEN ใช้ไม่ได้" → Issue token ใหม่แล้ววางใน Secrets ใหม่
- ไม่มีกลุ่มในรายการ → ตรวจข้อ 4 (Verify ต้อง Success) แล้วพิมพ์ในกลุ่ม 1 ครั้ง กดรีเฟรช
