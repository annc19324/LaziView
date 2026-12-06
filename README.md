# LaziView — Website Uptime Monitor

Ứng dụng web giám sát trạng thái website (Uptime Monitor) gọn nhẹ, không phụ thuộc thư viện runtime bên ngoài, hỗ trợ deploy linh hoạt trên **Render**, **Vercel** và **Cloudflare Workers**. Chống báo động giả từ Cloudflare WAF/Challenge và gửi cảnh báo tức thời qua **Telegram Bot**.

## Tính năng chính

- **Phân loại trạng thái thông minh**:
  - `UP` (`#10b981`): HTTP `200–299`.
  - `CF_SHIELDED` (`#F4a82c`): HTTP `403` có header `server: cloudflare` / `cf-mitigated`, hoặc `503`/`429` có `cf-mitigated` — máy chủ vẫn sống, **không** báo lỗi giả.
  - `DOWN` (`#C14d7c`): HTTP `>= 500`, lỗi mạng/timeout (15s) hoặc mã lỗi khác.
- **Cảnh báo Telegram Bot**: Tự động nhắn tin khi chuyển `UP`/`CF_SHIELDED` → `DOWN` và khi khôi phục kèm thời gian gián đoạn.
- **Giao diện Dark Mode đầy đủ**: Banner tổng quan, 90 vạch lịch sử kèm tooltip chi tiết, biểu đồ độ trễ (ms), nhật ký sự cố, thêm / sửa / xóa URL và kiểm tra thủ công.
- **Bảo mật tùy chọn**: Thiết lập biến `ADMIN_PASSWORD` để khóa các thao tác thêm/sửa/xóa/kiểm tra thủ công; `CRON_SECRET` để bảo vệ endpoint `/api/cron`.
- **Đa nền tảng & lưu trữ linh hoạt**:
  - **Render**: Chạy Node.js server (`server.js`) kèm cron nội bộ mỗi 5 phút; lưu JSON local hoặc Upstash Redis.
  - **Vercel**: Chạy Serverless Functions (`api/index.js`, `api/cron.js`); hỗ trợ Vercel KV / Upstash Redis (tự fallback về `/tmp` nếu chưa gắn KV).
  - **Cloudflare Workers**: Chạy `worker.js` kèm Cron Trigger 5 phút và Cloudflare KV (1 KV key duy nhất).

---

## Cấu trúc thư mục

```text
LaziView/
├── src/
│   ├── core.js          # Engine kiểm tra URL, Telegram, API Router, Auth & Dashboard UI
│   ├── storage.js       # Adapter Cloudflare KV & Upstash/Vercel KV REST
│   ├── node-storage.js  # Auto-storage cho Node.js (Vercel KV / Upstash / Local JSON)
│   └── node-http.js     # Bộ chuyển đổi Node HTTP <-> Fetch API
├── api/
│   ├── index.js         # Vercel Serverless Function (Dashboard + API)
│   └── cron.js          # Vercel Cron endpoint (/api/cron)
├── server.js            # Render / Node.js standalone server (có sẵn Cron 5 phút)
├── worker.js            # Cloudflare Workers entrypoint
├── render.yaml          # Render Blueprint (1-click deploy)
├── vercel.json          # Cấu hình routing & cron cho Vercel
├── wrangler.toml        # Cấu hình Cloudflare Workers
├── .env.example         # Danh sách biến môi trường mẫu
└── package.json
```

---

## 1. Deploy lên Render

1. Đăng nhập [Render](https://dashboard.render.com/) → **New +** → **Blueprint** (hoặc **Web Service**).
2. Kết nối repository GitHub `annc19324/LaziView`.
   - Nếu chọn **Blueprint**, Render tự đọc [render.yaml](render.yaml).
   - Nếu chọn **Web Service** thủ công:
     - **Runtime**: `Node`
     - **Build Command**: *(để trống)*
     - **Start Command**: `npm start`
     - **Health Check Path**: `/api/health`
3. Thêm các biến môi trường (Environment Variables):
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` *(tùy chọn)*
   - `ADMIN_PASSWORD` *(khuyên dùng để bảo vệ dashboard)*
   - `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` *(khuyên dùng trên gói Free để không mất lịch sử khi Render restart/sleep)*

> **Lưu ý gói Free của Render:** Render Free sẽ sleep sau 15 phút không có truy cập. Bạn có thể tạo lịch ping miễn phí mỗi 5 phút tới `https://<app-cua-ban>.onrender.com/api/cron?secret=<CRON_SECRET>` bằng [cron-job.org](https://cron-job.org/) để vừa giữ app thức vừa chạy kiểm tra đều đặn.

---

## 2. Deploy lên Vercel

1. Đăng nhập [Vercel](https://vercel.com/) → **Add New...** → **Project** → Import repo `annc19324/LaziView`.
2. Giữ nguyên cấu hình mặc định (**Framework Preset**: `Other`, không cần Build Command) → bấm **Deploy**.
3. Vào **Settings** → **Environment Variables** để thêm:
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
   - `ADMIN_PASSWORD` *(tùy chọn)*
   - `CRON_SECRET` *(bảo vệ `/api/cron`)*
   - **Lưu trữ bền vững**: Kết nối **Upstash Redis** (từ Vercel Marketplace) hoặc thêm `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (hoặc `KV_REST_API_URL` + `KV_REST_API_TOKEN`). Nếu chưa gắn, app vẫn chạy bình thường bằng file tạm `/tmp`.
4. **Cron mỗi 5 phút trên Vercel Free (Hobby)**:
   - File `vercel.json` mặc định đặt lịch `0 0 * * *` (1 lần/ngày) để tương thích gói Hobby.
   - Để kiểm tra **mỗi 5 phút miễn phí**, tạo một cron job trên [cron-job.org](https://cron-job.org/) gọi `GET https://<app-cua-ban>.vercel.app/api/cron?secret=<CRON_SECRET>` mỗi 5 phút.

---

## 3. Deploy lên Cloudflare Workers (Tùy chọn)

```bash
npm install
npx wrangler login
npx wrangler kv namespace create LAZIVIEW_KV
# Dán ID KV vào wrangler.toml
npm run cf:deploy
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
```

---

## Chạy thử trên máy cá nhân (Local)

```bash
npm start
# Mở trình duyệt tại http://localhost:3000
```

---

## Danh sách API Endpoints

| Method | Endpoint | Chức năng |
| :--- | :--- | :--- |
| `GET` | `/` | Giao diện Dashboard LaziView |
| `GET` | `/api/health` | Health check cho Render / giám sát |
| `GET` / `POST` | `/api/cron` | Chạy kiểm tra định kỳ toàn bộ URL (hỗ trợ `CRON_SECRET`) |
| `GET` | `/api/monitors` | Lấy danh sách URL, lịch sử 90 lần, thống kê & nhật ký sự cố |
| `POST` | `/api/monitors` | Thêm URL mới và kiểm tra ngay |
| `PUT` | `/api/monitors/:id` | Sửa tên hoặc URL mà không mất lịch sử |
| `DELETE` | `/api/monitors/:id` | Xóa URL khỏi danh sách giám sát |
| `POST` | `/api/check` | Kiểm tra thủ công toàn bộ danh sách URL |
| `POST` | `/api/check/:id` | Kiểm tra thủ công một URL cụ thể |
| `POST` | `/api/test-telegram` | Gửi tin nhắn kiểm tra kết nối Telegram Bot |
| `POST` | `/api/auth/verify` | Xác thực `ADMIN_PASSWORD` |
