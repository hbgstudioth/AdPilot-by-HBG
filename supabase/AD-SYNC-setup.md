# ตั้งค่า "ดึงข้อมูลอัตโนมัติทุกชั่วโมง" (R721)

ระบบจะดึงข้อมูลแอดจาก Meta ให้เองทุกชั่วโมง แล้วเก็บไว้ใน Supabase (ตาราง `ad_cache` เดิม)
คนที่เปิด AdPilot จะเห็นข้อมูลทันที ไม่ต้องรอดึงสด

ต้องทำ "ข้อมูลแอดโหลดเร็ว" (`AD-CACHE-setup.md`) ไว้ก่อนแล้ว ใช้เวลาตั้งค่าครั้งเดียวประมาณ 15 นาที

## ระบบทำงานยังไง
- ทุกชั่วโมง GitHub Actions ของ repo นี้จะเปิด AdPilot แบบไม่มีหน้าจอ แล้วดึงข้อมูลด้วยโค้ดชุดเดียวกับที่คนใช้ ผลจึงตรงกับที่เห็นในหน้าเว็บทุกอย่าง
- ดึงเฉพาะ **ชุดบัญชี + ช่วงวันที่** ที่มีคนเปิดดูภายใน 3 วันที่ผ่านมา (7 วัน / 14 วัน / 30 วัน / เดือนนี้ / วันนี้) ชุดที่ไม่มีใครเปิดเกิน 3 วันจะหยุดดึงเอง เพื่อประหยัดโควต้า Meta
- "เมื่อวาน" และ "เดือนที่แล้ว" ดึงวันละครั้ง เพราะตัวเลขไม่เปลี่ยนแล้ว
- ช่วงวันที่กำหนดเองไม่ดึงอัตโนมัติ
- ข้อมูลที่ระบบดึงไว้ไม่เกิน 65 นาที หน้าเว็บจะใช้เลย และขึ้นแถบเล็กๆ "ข้อมูลอัปเดตอัตโนมัติเมื่อ HH:MM น." พร้อมปุ่ม "ดึงล่าสุดตอนนี้"

ทำไมไม่รันใน Supabase: Edge Function ของ Supabase รันได้ไม่เกินราว 2.5–6 นาทีต่อครั้ง และใช้ CPU ได้น้อย การดึงหลายบัญชีพร้อมรายงานย่อยใช้เวลานานกว่านั้น
GitHub Actions ของ repo สาธารณะรันได้ฟรี นานสุด 6 ชั่วโมงต่อครั้ง

## 1. อัปเดตตาราง (Supabase > SQL Editor)
New query > วางบรรทัดนี้ > Run (รันซ้ำได้ ไม่เสียหาย)
```sql
alter table public.ad_cache add column if not exists rk text;
```

## 2. อัปเดตฟังก์ชัน adcache (Supabase > Edge Functions > adcache > Code)
วางโค้ดใหม่จาก `functions/adcache/index.ts` แทนของเดิมทั้งหมด > Deploy
(Verify JWT ยังปิดไว้เหมือนเดิม)

## 3. สร้าง Token ของ System User ใน Meta (ทำเองเท่านั้น ห้ามส่ง token ให้ใคร รวมถึง Claude)
1. เปิด business.facebook.com > Settings (การตั้งค่าธุรกิจ)
2. Accounts > Apps: ตรวจว่ามีแอป **AdPilot by HBG** อยู่ ถ้าไม่มีให้ Add > Connect an app ID แล้วใส่ App ID ของแอป
3. Users > System users > Add: ตั้งชื่อ เช่น `adpilot-sync` บทบาท Employee
4. ที่ System user นั้น > Assign assets > Ad accounts: เลือกทุกบัญชีที่ต้องการให้ดึงอัตโนมัติ ให้สิทธิ์ **View performance** (ดูผลอย่างเดียวพอ)
5. Generate new token > เลือกแอป AdPilot by HBG > Token expiration: **Never** > ติ๊กสิทธิ์ `ads_read` > Generate
6. คัดลอก token ไว้ (จะเห็นครั้งเดียว)

## 4. ใส่ Token ใน GitHub (repo hbgstudioth/AdPilot-by-HBG)
1. Settings > Secrets and variables > Actions > New repository secret
2. Name: `META_SYSTEM_TOKEN`
3. Secret: วาง token จากข้อ 3 > Add secret

GitHub จะซ่อนค่านี้ไว้ ไม่มีใครเห็นหรือคัดลอกออกได้ รวมถึงใน log ด้วย

## 5. ทดสอบ
1. แท็บ Actions ของ repo (ถ้า GitHub ถามให้เปิดใช้ workflow ให้กดเปิด)
2. เลือก **AdPilot hourly sync** > Run workflow
3. รอ 1–5 นาที แล้วเปิด log จะเห็นแค่จำนวน เช่น `set 1/2 (4 accounts, 14d): saved in 95s` ไม่มีเลขบัญชี ชื่อ หรือข้อมูลแอด

ครั้งแรกอาจขึ้นว่า "need a pull now: 0" เพราะยังไม่มีใครเปิดหน้าเว็บหลังอัปเดต ให้เปิด AdPilot ด้วยชุดบัญชีที่ใช้บ่อยหนึ่งรอบ แล้วกด Run workflow อีกครั้ง

## ปิดชั่วคราว
Actions > AdPilot hourly sync > ปุ่ม ··· > Disable workflow
หรือลบ secret `META_SYSTEM_TOKEN` (ระบบจะหยุดเองโดยไม่ error)

## ความปลอดภัย
- Token อยู่ใน GitHub Secrets ที่เดียว ไม่อยู่ในโค้ด ไม่อยู่ในหน้าเว็บ
- Token มีสิทธิ์อ่านอย่างเดียว (`ads_read`) แก้แอดไม่ได้
- ฟังก์ชัน adcache ยังตรวจกับ Facebook ทุกครั้งว่า token เห็นทุกบัญชีในชุดนั้นจริง
- Log ของ repo สาธารณะเปิดให้คนอื่นดูได้ สคริปต์จึงพิมพ์แค่จำนวนและเวลา
- ถ้า token หลุด: Meta Business Settings > System users > Revoke tokens แล้วสร้างใหม่
