const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const path = require('path');
const connectDB = require('./src/config/db');
const Groq = require("groq-sdk");
const jwt = require('jsonwebtoken');

// 1. CẤU HÌNH & KHỞI TẠO
dotenv.config();
const app = express();
app.set('trust proxy', true);

// 2. KẾT NỐI DATABASE
connectDB();

// 3. KHỞI TẠO AI GROQ
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
let chatContext = [];

// 4. MIDDLEWARE
const allowedOrigins = [
    'http://localhost:3000',
    'http://localhost:4100',
    'http://localhost:4001',
    'http://localhost:5173',
    'http://localhost:5174',
    'http://localhost:8081',
    'http://localhost:8082',
    'https://cafe-sync-intelligent-system.vercel.app',
    'https://cafe-sync-intelligent-system-rdrl.vercel.app',
    'https://cafe-sync-admin.vercel.app'
];

app.use(cors({
    origin: allowedOrigins,
    credentials: true
}));
app.use(express.json());

// 4.5. KHỞI TẠO PASSPORT (CHO GOOGLE OAUTH 2.0)
const passport = require('./src/config/passport');
app.use(passport.initialize());

// 5. CẤU HÌNH THƯ MỤC TĨNH
app.use('/images', express.static(path.join(__dirname, 'public/images')));

// ---------------------------------------------------------
// 5.5. KHỞI TẠO SOCKET.IO TRƯỚC ROUTES (QUAN TRỌNG ĐỂ REAL-TIME)
// ---------------------------------------------------------
const http = require('http');
const server = http.createServer(app);
const { Server } = require("socket.io");

const io = new Server(server, {
    cors: {
        origin: allowedOrigins,
        credentials: true
    }
});

io.on('connection', (socket) => {
    console.log('🔌 Một khách đã kết nối (ID: ' + socket.id + ')');
    socket.on('disconnect', () => {
        console.log('❌ Một khách đã ngưng kết nối');
    });
});

// Lưu iO vào app để truy cập từ route/controller
app.set('io', io);
const liveClients = new Set();
const notifyClients = (resource) => {
    for (const client of liveClients) client.write('data: ' + JSON.stringify({ resource }) + '\n\n');
};
app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write('data: {"resource":"reconnect"}\n\n');
    liveClients.add(res);
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 20000);
    req.on('close', () => { clearInterval(heartbeat); liveClients.delete(res); });
});
const { expireTables } = require('./src/services/tableOccupancy');
const { reconcileExpiredReservations } = require('./src/controllers/orderController');
let expiringTables = false;
setInterval(async () => {
    if (expiringTables || require('mongoose').connection.readyState !== 1) return;
    expiringTables = true;
    try { if (await expireTables(io)) notifyClients('tables'); }
    catch { console.error('Không cập nhật được bàn hết hạn. Sẽ thử lại.'); }
    finally { expiringTables = false; }
}, 30000).unref();

let reconcilingInventory = false;
setInterval(async () => {
    if (reconcilingInventory || require('mongoose').connection.readyState !== 1) return;
    reconcilingInventory = true;
    try {
        if (await reconcileExpiredReservations(app)) {
            io.emit('data_changed', { resource: 'orders' });
            notifyClients('orders');
        }
    }
    catch { console.error('Không rà soát được giữ kho hết hạn. Sẽ thử lại.'); }
    finally { reconcilingInventory = false; }
}, 60000).unref();

// Notify clients after successful writes without transmitting document contents.
app.use('/api', (req, res, next) => {
    const resource = req.path.startsWith('/auth/register') ? 'users' : req.path.split('/')[1];
    const paymentCheck = req.path.endsWith('/pos-payment-status');
    const cancellingOrder = req.method === 'GET' && req.path.startsWith('/orders/cancel/');
    const tableStatusUpdate = req.method === 'PUT' && /^\/tables\/[^/]+\/status$/.test(req.path);
    res.on('finish', () => {
        const successfulWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && res.statusCode < 300;
        if (successfulWrite || (cancellingOrder && res.statusCode < 400)) {
            if (paymentCheck && !req.paymentReleased) return;
            if (req.paymentReleased) notifyClients('payments');
            if (['products', 'categories', 'toppings', 'tables', 'users', 'orders', 'ingredients'].includes(resource)) {
                io.emit('data_changed', { resource });
                notifyClients(tableStatusUpdate ? 'table-status' : resource);
            }
        }
    });
    next();
});

// 6. ĐIỀU HƯỚNG ROUTES
// ---------------------------------------------------------
app.use("/api/auth", require("./src/routes/authRoutes"));
app.use("/api/orders", require("./src/routes/orderRoutes"));
app.use("/api/products", require("./src/routes/productRoutes"));
app.use("/api/toppings", require("./src/routes/toppingRoutes"));
app.use("/api/categories", require("./src/routes/category.routes"));
app.use("/api/users", require("./src/routes/userRoutes"));
app.use("/api/ingredients", require("./src/routes/ingredientRoutes"));
app.use("/api/reports", require("./src/routes/reportRoutes"));
app.use("/api/tables", require("./src/routes/tableRoutes"));
app.use("/api/recommendations", require("./src/routes/recommendationRoutes"));

// --- 7. CHỨC NĂNG AUTH CUSTOM ---
const User = require('./src/models/User');

app.post('/api/auth/register-custom', async (req, res) => {
    try {
        const { name, email, password, phone } = req.body;
        const exist = await User.findOne({ email });
        if (exist) return res.status(400).json({ message: "Email này đã được sử dụng rồi!" });

        const newUser = new User({
            name, email, username: email, password, phone, role: 'customer'
        });
        await newUser.save();
        res.json({ message: "Đăng ký thành công! 🎉" });
    } catch (error) {
        res.status(500).json({ message: "Lỗi hệ thống khi đăng ký." });
    }
});
// --- 8. AI ASSISTANT ---
app.post('/api/ai/chat', async (req, res) => {
    const { message, userName } = req.body;
    try {
        const Product = require('./src/models/Product');
        // Lấy danh sách sản phẩm thực tế trong DB
        const dbProducts = await Product.find().select('name price description _id');
        
        const menuText = dbProducts.map(p => `- ${p.name} (ID: ${p._id}, Giá: ${p.price}đ, Mô tả: ${p.description || 'Ngon tuyệt'}).`).join('\n');

        chatContext.push({ role: "user", content: message });
        if (chatContext.length > 10) chatContext.shift();

        const systemPrompt = `Bạn là Syncie, trợ lý ảo thông minh và vô cùng hiếu khách của quán CaféSync.
Khách hàng tên là: ${userName || 'Bạn'}.

Nhiệm vụ của bạn là tư vấn cho khách hàng về menu của quán.
QUY TẮC CỰC KỲ QUAN TRỌNG:
1. Bạn CHỈ ĐƯỢC PHÉP giới thiệu/tư vấn những món ăn/đồ uống thực sự có trong danh sách Thực đơn bên dưới. Tuyệt đối không tự bịa ra món mới không có tên trong danh sách.
2. Nếu khách hỏi món không có trong thực đơn, hãy từ chối lịch sự và gợi ý khách chọn các món trong thực đơn.
3. Khi giới thiệu một hoặc nhiều món cụ thể nào đó trong thực đơn, bạn BẮT BUỘC phải đính kèm mã định danh của món đó ngay trong câu trả lời theo cú pháp chính xác là: [Product:<id_sản_phẩm>].
   Ví dụ: "Hôm nay bạn có thể thử món Cà phê muối đặc trưng của quán nhé! [Product:69d362f64faad13bdcfb2de2]" hoặc "Quán có Trà sữa truyền thống ngọt ngào [Product:69ce856be29634cdd7933c0f] uống rất ngon nha!"
4. Trả lời bằng tiếng Việt thân thiện, hóm hỉnh, ngắn gọn và ấm áp.

Danh sách Thực đơn của quán CaféSync:
${menuText}`;

        const candidateModels = ["groq/compound-mini", "qwen/qwen3.8-27b", "groq/compound"];
        let chatCompletion = null;
        let lastError = null;

        for (const modelName of candidateModels) {
            try {
                chatCompletion = await groq.chat.completions.create({
                    messages: [
                        {
                            role: "system",
                            content: systemPrompt
                        },
                        ...chatContext
                    ],
                    model: modelName,
                    temperature: 0.6,
                });
                if (chatCompletion && chatCompletion.choices?.[0]?.message?.content) {
                    break;
                }
            } catch (err) {
                console.warn(`Groq model ${modelName} call failed:`, err.message);
                lastError = err;
            }
        }

        if (!chatCompletion || !chatCompletion.choices?.[0]?.message?.content) {
            throw lastError || new Error("Không thể kết nối với mô hình AI.");
        }

        const reply = chatCompletion.choices[0]?.message?.content || "";
        chatContext.push({ role: "assistant", content: reply });

        // Tìm các mã sản phẩm [Product:id] trong câu trả lời của AI
        const productRegex = /\[Product:([a-f\d]{24})\]/gi;
        let match;
        const recommendedIds = [];
        while ((match = productRegex.exec(reply)) !== null) {
            recommendedIds.push(match[1]);
        }

        let recommendedProducts = [];
        if (recommendedIds.length > 0) {
            const uniqueIds = [...new Set(recommendedIds)];
            recommendedProducts = await Product.find({ _id: { $in: uniqueIds } }).populate({ path: 'toppings', match: { status: 'active' } });
        }

        // Loại bỏ các tag [Product:id] trong nội dung phản hồi hiển thị
        const cleanedReply = reply.replace(/\[Product:[a-f\d]{24}\]/gi, '').trim();

        res.json({ 
            reply: cleanedReply, 
            products: recommendedProducts 
        });
    } catch (error) {
        console.error("Lỗi AI Assistant:", error);
        res.json({ reply: "Syncie đang bận một chút nha! ☕", products: [] });
    }
});

// 9. KHỞI CHẠY SERVER
const PORT = process.env.PORT || 5100;
server.listen(PORT, () => {
    console.log(`
    ----------------------------------------------
    🚀 CaféSync Server is blazing fast at: http://localhost:${PORT}
    🔌 Socket.io: Enabled & Loaded BEFORE Routes
    ----------------------------------------------
    `);
});
