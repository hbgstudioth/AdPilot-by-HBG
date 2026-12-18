# ส่งระยะลูกค้าและคำสั่งซื้อจากแชท AdPilot เข้า Meta (R760)

ปุ่มในกล่องแชท AdPilot:
- **ระยะลูกค้า** (มาใหม่ / มีคุณสมบัติ / สร้างคอนเวอร์ชันแล้ว) → ส่งเหตุการณ์ `LeadSubmitted` / `QualifiedLead`
- **฿ สร้างคำสั่งซื้อ** → ส่งเหตุการณ์ `Purchase` พร้อมยอดเงิน (บาท)

ทุกครั้งมีหน้าต่างยืนยันก่อนส่ง ลูกค้าไม่เห็นอะไรในแชท ถ้ายังไม่ได้ตั้งค่า ระบบบันทึกในเครื่องไว้ก่อน แล้วกด "ส่งให้ Meta" ย้อนหลังได้ (ภายใน 7 วัน)

## 1. Meta (Events Manager)
1. เปิด Events Manager > เลือกหรือสร้างชุดข้อมูล (Dataset / Pixel) ของธุรกิจ
2. ในการตั้งค่าชุดข้อมูล เชื่อมกับ **เพจ** ที่ใช้ยิงแอดแชท (ส่วน Business Messaging / Messenger) ทุกเพจที่ต้องการ
3. Business Settings > System Users > เลือก System User > Assign assets > ชุดข้อมูลนี้ (สิทธิ์ Manage)
4. Generate token ของ System User นี้ เลือกสิทธิ์ `ads_management` (และ `business_management` ถ้า Meta ขอ)
5. จด **Dataset ID** (ตัวเลข) ไว้ใช้ในข้อ 3

## 2. Supabase (ทำเองทั้งหมด ไม่ต้องส่งโทเค็นให้ใคร)
1. Edge Functions > Secrets > เพิ่ม `META_CAPI_TOKEN` = โทเค็นจากข้อ 1.4
2. Edge Functions > Deploy new function ชื่อ `capi-send` วางโค้ดจาก `supabase/functions/capi-send/index.ts`
3. ปิด **Verify JWT** ของฟังก์ชันนี้ (ฟังก์ชันตรวจโทเค็นเพจของผู้กดเองว่าดูแลเพจนั้นจริง)

## 3. AdPilot
1. เปิดแชทใดก็ได้ > กดป้ายระยะลูกค้าบนหัวแชท > "ตั้งค่าส่งเข้า Meta"
2. ใส่ Dataset ID ของแต่ละเพจ (เพจไหนเว้นว่าง = ไม่ส่ง)
3. ตอนทดสอบ ใส่ Test event code จาก Events Manager (แท็บ Test events) แล้วลองสร้างคำสั่งซื้อ 1 รายการ ดูว่าเหตุการณ์ขึ้นใน Events Manager แล้วค่อยลบ Test event code ออก

## 4. Ads Manager
- เพิ่มคอลัมน์ การซื้อ / มูลค่า Conversion การซื้อ / ROAS แล้วบันทึกเป็นชุดคอลัมน์
- ยอดจะขึ้นกับแอดที่ลูกค้าคนนั้นทักเข้ามา ภายในช่วงเวลาให้เครดิตของ Meta
