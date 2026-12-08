# KingMCBot

Bot [Mineflayer](https://github.com/PrismarineJS/mineflayer) (Node.js) cho server Minecraft chạy **offline mode**. Mặc định trỏ tới `kingmc.vn` (Java 1.21.11), có thể đổi host/port/phiên bản qua `CONFIG` hoặc biến môi trường.

## Tính năng

- Chạy tối đa 3 tài khoản cùng lúc, tự đăng nhập bằng `/dn <mật khẩu>`.
- Tự mở `/menu`, vào `/afk` và chọn khu AFK (ngôi sao nether).
- Anti-AFK (nhảy định kỳ), tự ăn khi đói.
- Tự kết nối lại, **đọc lý do bị kick** để quyết định thử lại hay dừng hẳn (xem [Xử lý khi bị kick](#xử-lý-khi-bị-kick)).
- Totem puller: khi người chơi được theo dõi nổ totem, bot chuột phải vào trapdoor để kéo pearl.
- Dashboard web: log, chat, bản đồ quanh bot, gửi lệnh, điều khiển tay, bật/tắt từng acc.

## Chạy nhanh

Yêu cầu: [Node.js](https://nodejs.org) 18 trở lên.

1. Tải hoặc `git clone` dự án.
2. Sao chép `accounts.example.json` thành `accounts.json`, điền tên và mật khẩu (xem bên dưới). Hoặc chạy `npm run prompt` để nhập ngay trên terminal và lưu lại.
3. Khởi động:
   - **Windows:** nhấp đúp `start.bat`.
   - **Linux / macOS / Termux:** `./start.sh`.

Lần đầu script tự chạy `npm install`. Khi bot lên, trình duyệt tự mở trang điều khiển (đã kèm key, không cần nhập). Đặt `NO_BROWSER=1` nếu không muốn tự mở.

## accounts.json

```json
{
  "watchPlayers": ["TenNguoiChoiCanTheoDoi"],
  "accounts": [
    { "username": "TenAcc1", "password": "matkhau1", "totemPuller": false, "afk": true, "autoStart": true },
    { "username": "TenAcc2", "password": "matkhau2", "autoStart": false }
  ]
}
```

| Trường | Ý nghĩa |
|---|---|
| `username`, `password` | Tên (3–16 ký tự chữ/số/`_`) và mật khẩu đăng nhập. |
| `totemPuller` | `true` để acc này kéo pearl khi người trong `watchPlayers` nổ totem. |
| `trapdoor` | `"auto"` (mặc định), `"look"` (trapdoor đang nhìn) hoặc `{ "x": 0, "y": 64, "z": 0 }`. |
| `afk` | `false` để acc này không tự vào khu AFK. |
| `autoStart` | `false` để acc nằm chờ, không tự vào server khi khởi động. |
| `watchPlayers` (ngoài `accounts`) | Danh sách người chơi mà totem của họ kích hoạt totem puller. Bỏ trống thì puller không hoạt động. |

`accounts.json` nằm trong `.gitignore`. **Không đưa file này (hay `dashboard.key`) lên GitHub.**

### Chọn acc cần chạy mà không phải sửa file

Nhập mật khẩu một lần duy nhất vào `accounts.json`, sau đó chọn acc bằng một trong các cách:

- `autoStart: false` cho các acc không muốn tự chạy.
- Chỉ định lúc khởi động: `start.bat TenAcc1 TenAcc2` hoặc `./start.sh TenAcc1 TenAcc2` (tương đương `npm start -- --only=TenAcc1,TenAcc2`). Acc không có trong danh sách vẫn hiện trên dashboard ở trạng thái chờ.
- Trên dashboard, chọn acc rồi bấm **Bật acc** / **Tắt acc**.

## Xử lý khi bị kick

Bot đọc nội dung kick và áp dụng quy tắc tương ứng. Số lần được đếm liên tiếp và đặt lại khi acc vào được game.

| Lý do | Hành động |
|---|---|
| Server bảo trì / khởi động lại (vd. "hãy quay lại vào 5h") | Thử đúng 1 lần, **dừng toàn bộ acc**. Nếu mọi acc đã dừng thì chương trình tự thoát. |
| Sai mật khẩu | Dừng acc đó, không thử lại. |
| Cần xác nhận IP mới qua Discord | Thử tối đa 5 lần, mỗi lần cách ít nhất 120 giây, rồi dừng acc. |
| Bị hệ thống chống bot chặn | Thử tối đa 3 lần, mỗi lần cách ít nhất 60 giây, rồi dừng acc. |
| Vào lại quá nhanh ("không spam") | Chờ ít nhất 65 giây rồi thử lại. |
| Lý do khác | Nối lại với thời gian chờ tăng dần (5s, 10s, 20s, 40s, tối đa 60s). |

Quy tắc nằm ở `CONFIG.kickRules` trong `bot.js` (biểu thức khớp, số lần tối đa, thời gian chờ, dừng cả nhóm hay không). Đặt `exitWhenAllStopped: false` nếu không muốn chương trình tự thoát.

Acc đã dừng không tự vào lại; bật lại bằng nút **Bật acc** hoặc chạy lại chương trình. Nếu sửa mật khẩu trong `accounts.json`, cần khởi động lại chương trình để nạp mật khẩu mới.

## Dashboard

- Mặc định chỉ nghe ở `127.0.0.1:3000`. Key tự tạo và lưu ở `dashboard.key`; địa chỉ kèm key được in ra console.
- Đặt `CONFIG.dashboard.host` thành `0.0.0.0` để mở cho điện thoại/máy khác trong cùng mạng. Kết nối là HTTP thường nên chỉ dùng trong mạng tin cậy.
- Mọi API đều cần key (gửi qua header `X-Key`); dò sai key quá 10 lần/phút thì bị khoá tạm theo IP.
- Ai có key đều gửi được lệnh bất kỳ bằng các acc (kể cả `/pay`). Giữ key kín.
- Lệnh trong game bắt đầu bằng `!` (`!pos`, `!eat`, ...) chỉ nhận từ người trong `watchPlayers`.

Console cũng nhận lệnh: gõ `help` để xem danh sách.

## Totem puller

Bot nhận tín hiệu người được theo dõi nổ totem từ 3 nguồn: gói tin trực tiếp từ server, mod Fabric `totem-signal` (POST tới `http://127.0.0.1:3001/totem-pop`, yêu cầu `Content-Type: application/json`), hoặc tin nhắn chat. Khi có tín hiệu, bot ngắm tâm trapdoor và chuột phải. Trapdoor là công tắc nên có thời gian hồi (`totem.cooldownMs`) để tránh bấm hai lần làm đảo trạng thái. Mod chỉ gửi được tới bot chạy cùng máy.

## Biến môi trường

| Biến | Tác dụng |
|---|---|
| `MC_HOST`, `MC_PORT`, `MC_VERSION` | Server và phiên bản. |
| `WATCH_PLAYERS` | Như `watchPlayers`, cách nhau bằng dấu phẩy. |
| `ACCOUNTS_JSON` | Nội dung accounts.json trên một dòng (dùng khi chạy trên cloud). |
| `DASH_KEY` | Key dashboard cố định, tối thiểu 16 ký tự. |
| `VIEW_DISTANCE` | Số chunk bot tải (2–12), càng nhỏ càng ít RAM. |
| `NO_BROWSER` | Không tự mở trình duyệt. |
| `PORT` | Có biến này thì bot coi như chạy trên cloud (dashboard nghe `0.0.0.0`, tắt ghi log file, tắt mod totem-signal, tắt tự thoát). |

## Chạy trên Render (tuỳ chọn)

`render.yaml` là Blueprint cho gói Free: đặt `ACCOUNTS_JSON` và `DASH_KEY` trong phần Environment (không ghi vào repo), và dùng một dịch vụ ping (vd. UptimeRobot) vào `/healthz` để dịch vụ không bị ngủ. Lưu ý:

- IP của Render thay đổi theo lần deploy nên có thể bị server đòi xác nhận IP lại.
- Mod totem-signal không tới được bot trên cloud.
- Trên cloud, bot không tự thoát khi acc dừng; acc nằm ở trạng thái "đã dừng" cho tới khi bật lại bằng dashboard.
- Chính sách của Render/UptimeRobot có thể thay đổi, hãy kiểm tra lại.

## Kiểm thử

```
npm test           # test đơn vị
npm run test:e2e   # bot thật nối tới server Minecraft giả dựng trong test
```

## Lưu ý khi sử dụng

Nhiều server cấm hoặc xử lý tài khoản dùng bot/treo máy. Hãy đọc nội quy của server trước khi dùng và tự chịu trách nhiệm về tài khoản của mình. Dự án không có bảo hành.
