/**
 * 4M-Y CODENAMES — Central Production Server v5
 * Manages: Live Rooms, Friends Status, and PeerJS Signaling Helper
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();

// تفعيل الـ CORS لحماية أمن البيانات والسماح للموقع بالاتصال بالسيرفر بأمان
app.use(cors({ origin: "*" }));
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// مصفوفات تخزين البيانات المؤقتة في ذاكرة السيرفر العشوائية (RAM)
let liveRooms = [];    // تخزين الغرف النشطة: [{ code, hostId, playerCount, settings, isPublic, createdAt }]
let onlineUsers = {};  // تخزين الأصدقاء المتصلين: { username: socketId }

// وقت صلاحية الغرفة التلقائي (3 ساعات) في حال عدم إغلاقها يدوياً
const ROOM_TTL = 3 * 60 * 60 * 1000;

io.on('connection', (socket) => {
  console.log(`[اتصال جديد] لاعب متصل بمعرف مؤقت: ${socket.id}`);

  // ════════════════ SYSTEM: نظام الأصدقاء وحالة الاتصال ════════════════
  
  // عند دخول لاعب باسمه المسجل في الـ LocalStorage
  socket.on('user_online', (username) => {
    if (!username) return;
    
    socket.username = username;
    onlineUsers[username] = socket.id;
    
    console.log(`[حساب متصل] اللاعب "${username}" نشط الآن.`);
    
    // إرسال قائمة بجميع الأسماء المتصلة حالياً إلى جميع اللاعبين لتحديث قائمة الأصدقاء فوراً
    io.emit('friends_status_update', Object.keys(onlineUsers));
  });


  // ════════════════ ROOMS: إدارة الغرف الحية ولائحة الانتظار ════════════════

  // عند قيام الهوست بإنشاء غرفة جديدة
  socket.on('create_room', (roomData) => {
    // إزالة أي غرف قديمة بنفس الكود تجنباً للتكرار
    liveRooms = liveRooms.filter(r => r.code !== roomData.code);

    const newRoom = {
      code: roomData.code,
      hostId: socket.id,
      playerCount: 1,
      isPublic: roomData.isPublic ?? true,
      settings: roomData.settings || { mode: 'team', gridSize: 25 },
      createdAt: Date.now()
    };

    liveRooms.push(newRoom);
    console.log(`[غرفة جديدة] تم إنشاء غرفة: ${newRoom.code} | عامة: ${newRoom.isPublic}`);

    // بث القائمة المحدثة للغرف العامة لجميع اللاعبين في نفس اللحظة
    _broadcastPublicRooms();
  });

  // تحديث عدد اللاعبين داخل الغرفة عند دخول أو خروج لاعب
  socket.on('update_players_count', ({ code, count }) => {
    const room = liveRooms.find(r => r.code === code);
    if (room) {
      room.playerCount = count;
      _broadcastPublicRooms();
    }
  });

  // إغلاق الغرفة يدوياً من قبل الهوست
  socket.on('close_room', (code) => {
    liveRooms = liveRooms.filter(r => r.code !== code);
    console.log(`[غرفة مغلقة] تم إغلاق الغرفة: ${code}`);
    _broadcastPublicRooms();
  });


  // ════════════════ CLEANUP: تنظيف السيرفر عند قطع الاتصال ════════════════
  
  socket.on('disconnect', () => {
    // 1. تنظيف الأصدقاء المتصلين
    if (socket.username) {
      delete onlineUsers[socket.username];
      // إرسال التحديث لجميع المستخدمين لتبديل حالة الصديق إلى Offline
      io.emit('friends_status_update', Object.keys(onlineUsers));
      console.log(`[قطع اتصال] اللاعب "${socket.username}" خرج من اللعبة.`);
    }

    // 2. تنظيف الغرف (إذا كان اللاعب المتصل هو الهوست، نقوم بحذف غرفته فوراً)
    const ownedRooms = liveRooms.filter(r => r.hostId === socket.id);
    if (ownedRooms.length > 0) {
      liveRooms = liveRooms.filter(r => r.hostId !== socket.id);
      console.log(`[تنظيف الغرف] تم حذف الغرف التابعة للهوست المغادر.`);
      _broadcastPublicRooms();
    }
  });
});

// دالة مساعدة لتنظيف الغرف منتهية الصلاحية وإرسال الغرف العامة النشطة فقط للجميع
function _broadcastPublicRooms() {
  const now = Date.now();
  // إبقاء الغرف التي لم تتجاوز الـ TTL فقط
  liveRooms = liveRooms.filter(r => (now - r.createdAt) < ROOM_TTL);
  
  // تصفية الغرف العامة (isPublic === true) لإرسالها للرواق الرئيسي (Lobby)
  const publicRooms = liveRooms.filter(r => r.isPublic);
  io.emit('rooms_updated', publicRooms);
}

// مسار فحص الجاهزية (Health Check) للتأكد أن سيرفر ريندر مستيقظ ويعمل
app.get('/', (req, res) => {
  res.json({
    status: "running",
    game: "4M-Y CODENAMES Server",
    version: "5.0",
    stats: {
      online_players: Object.keys(onlineUsers).length,
      active_rooms: liveRooms.length
    }
  });
});

// تشغيل الخادم على المنفذ المخصص من ريندر أو 3000 محلياً
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`[جاهز] سيرفر اللعبة يعمل الآن بنجاح على المنفذ: ${PORT}`);
});
