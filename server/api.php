<?php
/**
 * Piri Bilgisayar - Teknik Servis Takip API
 * PHP 7.4+ ve pdo_sqlite gerekir.
 * Veritabanı: data/servis.db (ilk çalıştırmada otomatik oluşur)
 */

error_reporting(E_ALL);
ini_set('display_errors', '0');
date_default_timezone_set('Europe/Istanbul');

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Headers: Content-Type, X-Token');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') { http_response_code(204); exit; }

define('DATA_DIR', __DIR__ . '/data');
define('DB_FILE', DATA_DIR . '/servis.db');

function out($data, $code = 200) {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}
function fail($msg, $code = 400) { out(['ok' => false, 'error' => $msg], $code); }

set_exception_handler(function ($e) { fail('Sunucu hatası: ' . $e->getMessage(), 500); });

if (!is_dir(DATA_DIR)) { @mkdir(DATA_DIR, 0775, true); }
if (!file_exists(DATA_DIR . '/.htaccess')) { @file_put_contents(DATA_DIR . '/.htaccess', "Require all denied\nDeny from all\n"); }
if (!file_exists(DATA_DIR . '/index.html')) { @file_put_contents(DATA_DIR . '/index.html', ''); }

$db = new PDO('sqlite:' . DB_FILE);
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$db->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
$db->exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

/* ---------- Şema ---------- */
$db->exec("
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, name TEXT, pass TEXT NOT NULL, is_admin INTEGER DEFAULT 0, created TEXT);
CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created TEXT, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS technicians (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accessories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS statuses (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, color TEXT DEFAULT '#6c757d', kind TEXT DEFAULT 'active', sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created TEXT, updated TEXT,
  customer TEXT, phone TEXT, model TEXT, sn TEXT,
  complaint TEXT, first_look TEXT, technician TEXT,
  accessories TEXT DEFAULT '[]',
  price REAL DEFAULT 0,
  status_id INTEGER,
  payment TEXT DEFAULT 'unpaid',
  payment_note TEXT DEFAULT '',
  invoice INTEGER DEFAULT 0,
  private_note TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id INTEGER NOT NULL, date TEXT, tech TEXT, status_id INTEGER, text TEXT, FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS parts (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id INTEGER NOT NULL, date TEXT, type TEXT, brand TEXT, model TEXT, sn TEXT, note TEXT, FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS idx_hist_dev ON history(device_id);
CREATE INDEX IF NOT EXISTS idx_parts_dev ON parts(device_id);
");

if ((int)$db->query('SELECT COUNT(*) FROM statuses')->fetchColumn() === 0) {
    $st = $db->prepare('INSERT INTO statuses(name,color,kind,sort) VALUES(?,?,?,?)');
    foreach ([
        ['Servise Giriş Yaptı', '#6c757d', 'active', 1],
        ['İnceleniyor', '#0d6efd', 'active', 2],
        ['Parça Bekleniyor', '#fd7e14', 'waiting', 3],
        ['Müşteri Onayı Bekleniyor', '#ffc107', 'active', 4],
        ['Garantiye Gönderildi', '#6f42c1', 'warranty', 5],
        ['Onarım Tamamlandı', '#198754', 'done', 6],
        ['Teslim Edildi', '#0dcaf0', 'delivered', 7],
        ['İade Edildi', '#dc3545', 'returned', 8],
    ] as $r) { $st->execute($r); }
    $st = $db->prepare('INSERT INTO accessories(name) VALUES(?)');
    foreach (['Kablosuz Klavye','Kablolu Klavye','Notebook Çantası','Notebook Adaptörü','Notebook Bataryası','Power Kablo','Usb Kablo','HDMI Kablo','Vga Kablo','Saklama Poşeti','Adaptör','Kulaklık','Hoparlör','USB Wifi Alıcı','USB bluetooth Alıcı','Kablosuz Mouse','Kablolu Mouse','USB Mouse Alıcı'] as $a) { $st->execute([$a]); }
    $set = $db->prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)');
    foreach ([
        'shop_name' => 'Piri Bilgisayar',
        'shop_sub' => 'Bilgisayar ve Güvenlik Sistemleri',
        'shop_phone' => '',
        'shop_address' => '',
        'receipt_note' => 'Teslim tarihinden itibaren 30 gün içinde alınmayan cihazlardan firmamız sorumlu değildir.',
        'wa_template' => 'Sayın {musteri}, {cihaz} cihazınızın durumu: {durum}. Ücret: {ucret}. {firma}',
    ] as $k => $v) { $set->execute([$k, $v]); }
}

/* ---------- Yardımcılar ---------- */
function now() { return date('Y-m-d H:i:s'); }
function input() {
    static $in = null;
    if ($in === null) {
        $raw = file_get_contents('php://input');
        $in = $raw ? (json_decode($raw, true) ?: []) : [];
        $in = array_merge($_GET, $_POST, $in);
    }
    return $in;
}
function p($k, $def = null) { $i = input(); return array_key_exists($k, $i) ? $i[$k] : $def; }
function s($k, $def = '') { $v = p($k, $def); return is_string($v) ? trim($v) : (is_null($v) ? $def : (string)$v); }

function current_user($db) {
    $tok = $_SERVER['HTTP_X_TOKEN'] ?? ($_GET['token'] ?? '');
    if (!$tok) return null;
    $st = $db->prepare('SELECT u.id,u.username,u.name,u.is_admin FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.token=?');
    $st->execute([$tok]);
    return $st->fetch() ?: null;
}
function require_user($db) { $u = current_user($db); if (!$u) fail('Oturum geçersiz, tekrar giriş yapın.', 401); return $u; }
function require_admin($db) { $u = require_user($db); if (!$u['is_admin']) fail('Bu işlem için yönetici yetkisi gerekir.', 403); return $u; }

function settings_all($db) {
    $r = [];
    foreach ($db->query('SELECT key,value FROM settings') as $row) $r[$row['key']] = $row['value'];
    return $r;
}
function kinds_where($f) {
    switch ($f) {
        case 'active':    return "(s.kind IS NULL OR s.kind NOT IN ('delivered','returned'))";
        case 'waiting':   return "s.kind='waiting'";
        case 'done':      return "s.kind='done'";
        case 'delivered': return "s.kind='delivered'";
        case 'returned':  return "s.kind='returned'";
        case 'warranty':  return "s.kind='warranty'";
        case 'unpaid':    return "d.payment='unpaid'";
        case 'paid':      return "d.payment='paid'";
        case 'invoice':   return "d.invoice=1";
        default:          return '1=1';
    }
}
function stats($db) {
    $r = [];
    foreach (['active','waiting','done','delivered','returned','unpaid','paid','invoice','warranty','all'] as $f) {
        $r[$f] = (int)$db->query('SELECT COUNT(*) FROM devices d LEFT JOIN statuses s ON s.id=d.status_id WHERE ' . kinds_where($f))->fetchColumn();
    }
    return $r;
}
function device_full($db, $id) {
    $st = $db->prepare('SELECT d.*, s.name AS status_name, s.color AS status_color, s.kind AS status_kind FROM devices d LEFT JOIN statuses s ON s.id=d.status_id WHERE d.id=?');
    $st->execute([$id]);
    $d = $st->fetch();
    if (!$d) fail('Kayıt bulunamadı', 404);
    $d['accessories'] = json_decode($d['accessories'] ?: '[]', true) ?: [];
    $h = $db->prepare('SELECT h.*, s.name AS status_name, s.color AS status_color FROM history h LEFT JOIN statuses s ON s.id=h.status_id WHERE h.device_id=? ORDER BY h.date ASC, h.id ASC');
    $h->execute([$id]);
    $d['history'] = $h->fetchAll();
    $pq = $db->prepare('SELECT * FROM parts WHERE device_id=? ORDER BY id ASC');
    $pq->execute([$id]);
    $d['parts'] = $pq->fetchAll();
    return $d;
}
/** Cihazın durumunu en son işlem kaydına göre günceller */
function sync_status($db, $device_id) {
    $st = $db->prepare('SELECT status_id FROM history WHERE device_id=? AND status_id IS NOT NULL ORDER BY date DESC, id DESC LIMIT 1');
    $st->execute([$device_id]);
    $sid = $st->fetchColumn();
    if ($sid) $db->prepare('UPDATE devices SET status_id=?, updated=? WHERE id=?')->execute([$sid, now(), $device_id]);
}
function first_status_id($db) { return (int)$db->query("SELECT id FROM statuses ORDER BY sort, id LIMIT 1")->fetchColumn(); }

/* ---------- İşlemler ---------- */
$action = s('action');

switch ($action) {

case 'ping':
    out(['ok' => true, 'app' => 'piri-servis', 'needs_setup' => (int)$db->query('SELECT COUNT(*) FROM users')->fetchColumn() === 0]);

case 'setup': // ilk yönetici hesabı
    if ((int)$db->query('SELECT COUNT(*) FROM users')->fetchColumn() > 0) fail('Kurulum zaten yapılmış.');
    $u = s('username'); $pw = s('password'); $name = s('name');
    if (strlen($u) < 3 || strlen($pw) < 6) fail('Kullanıcı adı en az 3, şifre en az 6 karakter olmalı.');
    $db->prepare('INSERT INTO users(username,name,pass,is_admin,created) VALUES(?,?,?,1,?)')->execute([$u, $name ?: $u, password_hash($pw, PASSWORD_DEFAULT), now()]);
    if ($name) $db->prepare('INSERT INTO technicians(name) VALUES(?)')->execute([$name]);
    // devam: login
case 'login':
    $st = $db->prepare('SELECT * FROM users WHERE username=?');
    $st->execute([s('username')]);
    $u = $st->fetch();
    if (!$u || !password_verify(s('password'), $u['pass'])) { usleep(600000); fail('Kullanıcı adı veya şifre hatalı.', 401); }
    $tok = bin2hex(random_bytes(24));
    $db->prepare('INSERT INTO tokens(token,user_id,created) VALUES(?,?,?)')->execute([$tok, $u['id'], now()]);
    out(['ok' => true, 'token' => $tok, 'user' => ['id' => $u['id'], 'username' => $u['username'], 'name' => $u['name'], 'is_admin' => (int)$u['is_admin']]]);

case 'logout':
    $tok = $_SERVER['HTTP_X_TOKEN'] ?? '';
    $db->prepare('DELETE FROM tokens WHERE token=?')->execute([$tok]);
    out(['ok' => true]);

case 'bootstrap':
    $u = require_user($db);
    out([
        'ok' => true,
        'user' => $u,
        'settings' => settings_all($db),
        'technicians' => $db->query('SELECT * FROM technicians ORDER BY name')->fetchAll(),
        'accessories' => $db->query('SELECT * FROM accessories ORDER BY id')->fetchAll(),
        'statuses' => $db->query('SELECT * FROM statuses ORDER BY sort, id')->fetchAll(),
        'stats' => stats($db),
    ]);

case 'stats':
    require_user($db);
    out(['ok' => true, 'stats' => stats($db)]);

case 'devices':
    require_user($db);
    $f = s('f', 'active');
    $q = s('q');
    $limit = max(1, min(200, (int)p('limit', 30)));
    $offset = max(0, (int)p('offset', 0));
    $where = [kinds_where($f)];
    $args = [];
    if ($q !== '') {
        $where = ['1=1']; // arama tüm kayıtlarda yapılır
        $where[] = '(d.customer LIKE ? OR d.phone LIKE ? OR d.model LIKE ? OR d.sn LIKE ? OR CAST(d.id AS TEXT)=?)';
        $like = '%' . $q . '%';
        array_push($args, $like, $like, $like, $like, $q);
    }
    $sql = 'FROM devices d LEFT JOIN statuses s ON s.id=d.status_id WHERE ' . implode(' AND ', $where);
    $cnt = $db->prepare('SELECT COUNT(*) ' . $sql); $cnt->execute($args);
    $st = $db->prepare('SELECT d.id,d.created,d.customer,d.phone,d.model,d.sn,d.price,d.payment,d.invoice,d.status_id,s.name AS status_name,s.color AS status_color,s.kind AS status_kind ' . $sql . " ORDER BY d.id DESC LIMIT $limit OFFSET $offset");
    $st->execute($args);
    out(['ok' => true, 'total' => (int)$cnt->fetchColumn(), 'items' => $st->fetchAll()]);

case 'device':
    require_user($db);
    out(['ok' => true, 'device' => device_full($db, (int)p('id'))]);

case 'device_save':
    $u = require_user($db);
    $id = (int)p('id', 0);
    $acc = p('accessories', []);
    $fields = [
        'customer' => s('customer'), 'phone' => s('phone'), 'model' => s('model'), 'sn' => s('sn'),
        'complaint' => s('complaint'), 'first_look' => s('first_look'), 'technician' => s('technician'),
        'accessories' => json_encode(is_array($acc) ? array_values($acc) : [], JSON_UNESCAPED_UNICODE),
        'price' => (float)str_replace(',', '.', (string)p('price', 0)),
    ];
    if ($fields['customer'] === '') fail('Müşteri adı zorunlu.');
    if ($id) {
        $set = implode(',', array_map(function ($k) { return "$k=?"; }, array_keys($fields)));
        $db->prepare("UPDATE devices SET $set, updated=? WHERE id=?")->execute(array_merge(array_values($fields), [now(), $id]));
    } else {
        $sid = first_status_id($db);
        $fields['status_id'] = $sid; $fields['created'] = now(); $fields['updated'] = now();
        $cols = implode(',', array_keys($fields));
        $qs = implode(',', array_fill(0, count($fields), '?'));
        $db->prepare("INSERT INTO devices($cols) VALUES($qs)")->execute(array_values($fields));
        $id = (int)$db->lastInsertId();
        $txt = 'Cihaz servise giriş yaptı.';
        if ($fields['complaint'] !== '') $txt .= ' Müşteri Şikayeti: ' . $fields['complaint'] . '.';
        if ($fields['first_look'] !== '') $txt .= ' İlk Görüş: ' . $fields['first_look'];
        $db->prepare('INSERT INTO history(device_id,date,tech,status_id,text) VALUES(?,?,?,?,?)')
           ->execute([$id, now(), $fields['technician'] ?: $u['name'], $sid, $txt]);
    }
    out(['ok' => true, 'id' => $id]);

case 'device_patch': // özel not / ödeme / fatura
    require_user($db);
    $id = (int)p('id');
    $allowed = ['private_note', 'payment', 'payment_note', 'invoice', 'price'];
    $sets = []; $args = [];
    foreach ($allowed as $k) {
        if (array_key_exists($k, input())) {
            $v = p($k);
            if ($k === 'invoice') $v = $v ? 1 : 0;
            if ($k === 'payment' && !in_array($v, ['paid', 'unpaid', 'free'], true)) $v = 'unpaid';
            if ($k === 'price') $v = (float)str_replace(',', '.', (string)$v);
            $sets[] = "$k=?"; $args[] = $v;
        }
    }
    if ($sets) { $args[] = now(); $args[] = $id; $db->prepare('UPDATE devices SET ' . implode(',', $sets) . ', updated=? WHERE id=?')->execute($args); }
    out(['ok' => true]);

case 'device_delete':
    require_user($db);
    $db->prepare('DELETE FROM devices WHERE id=?')->execute([(int)p('id')]);
    out(['ok' => true]);

case 'device_copy':
    $u = require_user($db);
    $d = device_full($db, (int)p('id'));
    $sid = first_status_id($db);
    $db->prepare('INSERT INTO devices(created,updated,customer,phone,model,sn,complaint,first_look,technician,accessories,price,status_id,payment) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
       ->execute([now(), now(), $d['customer'], $d['phone'], $d['model'], $d['sn'], $d['complaint'], $d['first_look'], $d['technician'], json_encode($d['accessories'], JSON_UNESCAPED_UNICODE), $d['price'], $sid, 'unpaid']);
    $nid = (int)$db->lastInsertId();
    $db->prepare('INSERT INTO history(device_id,date,tech,status_id,text) VALUES(?,?,?,?,?)')
       ->execute([$nid, now(), $u['name'], $sid, 'Cihaz servise giriş yaptı. (#' . $d['id'] . ' kaydından kopyalandı)']);
    out(['ok' => true, 'id' => $nid]);

case 'history_save':
    require_user($db);
    $id = (int)p('id', 0);
    $dev = (int)p('device_id');
    $date = s('date') ?: now();
    $date = str_replace('T', ' ', $date);
    if (strlen($date) === 16) $date .= ':00';
    $sid = p('status_id') ? (int)p('status_id') : null;
    if ($id) {
        $db->prepare('UPDATE history SET date=?, tech=?, status_id=?, text=? WHERE id=?')->execute([$date, s('tech'), $sid, s('text'), $id]);
        $dev = (int)$db->query('SELECT device_id FROM history WHERE id=' . $id)->fetchColumn();
    } else {
        $db->prepare('INSERT INTO history(device_id,date,tech,status_id,text) VALUES(?,?,?,?,?)')->execute([$dev, $date, s('tech'), $sid, s('text')]);
    }
    sync_status($db, $dev);
    out(['ok' => true]);

case 'history_delete':
    require_user($db);
    $id = (int)p('id');
    $dev = (int)$db->query('SELECT device_id FROM history WHERE id=' . $id)->fetchColumn();
    $db->prepare('DELETE FROM history WHERE id=?')->execute([$id]);
    if ($dev) sync_status($db, $dev);
    out(['ok' => true]);

case 'part_save':
    require_user($db);
    if (s('type') === '') fail('Parça tipi seçin.');
    $db->prepare('INSERT INTO parts(device_id,date,type,brand,model,sn,note) VALUES(?,?,?,?,?,?,?)')
       ->execute([(int)p('device_id'), now(), s('type'), s('brand'), s('model'), s('sn'), s('note')]);
    out(['ok' => true]);

case 'part_delete':
    require_user($db);
    $db->prepare('DELETE FROM parts WHERE id=?')->execute([(int)p('id')]);
    out(['ok' => true]);

case 'parts_search':
    require_user($db);
    $q = '%' . s('q') . '%';
    $st = $db->prepare('SELECT p.*, d.customer, d.model AS device_model FROM parts p JOIN devices d ON d.id=p.device_id WHERE p.sn LIKE ? OR p.brand LIKE ? OR p.model LIKE ? OR p.type LIKE ? OR p.note LIKE ? ORDER BY p.id DESC LIMIT 100');
    $st->execute([$q, $q, $q, $q, $q]);
    out(['ok' => true, 'items' => $st->fetchAll()]);

case 'report':
    require_user($db);
    $m = s('month') ?: date('Y-m');
    if (!preg_match('/^\d{4}-\d{2}$/', $m)) fail('Geçersiz ay');
    $like = $m . '%';
    $one = function ($sql, $args) use ($db) { $st = $db->prepare($sql); $st->execute($args); return $st->fetchColumn(); };
    $r = [
        'month' => $m,
        'new' => (int)$one('SELECT COUNT(*) FROM devices WHERE created LIKE ?', [$like]),
        'delivered' => (int)$one("SELECT COUNT(DISTINCT h.device_id) FROM history h JOIN statuses s ON s.id=h.status_id WHERE s.kind='delivered' AND h.date LIKE ?", [$like]),
        'done' => (int)$one("SELECT COUNT(DISTINCT h.device_id) FROM history h JOIN statuses s ON s.id=h.status_id WHERE s.kind='done' AND h.date LIKE ?", [$like]),
        'paid_sum' => (float)$one("SELECT COALESCE(SUM(price),0) FROM devices WHERE payment='paid' AND created LIKE ?", [$like]),
        'unpaid_sum' => (float)$one("SELECT COALESCE(SUM(price),0) FROM devices WHERE payment='unpaid' AND created LIKE ?", [$like]),
        'unpaid_all' => (float)$one("SELECT COALESCE(SUM(d.price),0) FROM devices d LEFT JOIN statuses s ON s.id=d.status_id WHERE d.payment='unpaid' AND (s.kind IS NULL OR s.kind<>'returned')", []),
    ];
    $st = $db->prepare("SELECT COALESCE(NULLIF(technician,''),'Belirtilmemiş') AS name, COUNT(*) AS c, COALESCE(SUM(CASE WHEN payment='paid' THEN price ELSE 0 END),0) AS total FROM devices WHERE created LIKE ? GROUP BY name ORDER BY c DESC");
    $st->execute([$like]);
    $r['by_tech'] = $st->fetchAll();
    $r['by_status'] = $db->query("SELECT s.name, s.color, COUNT(d.id) AS c FROM statuses s LEFT JOIN devices d ON d.status_id=s.id GROUP BY s.id ORDER BY s.sort, s.id")->fetchAll();
    $st = $db->prepare("SELECT substr(created,1,7) AS m, COUNT(*) AS c, COALESCE(SUM(CASE WHEN payment='paid' THEN price ELSE 0 END),0) AS total FROM devices WHERE created >= ? GROUP BY m ORDER BY m");
    $st->execute([date('Y-m', strtotime('-11 months')) . '-01']);
    $r['months'] = $st->fetchAll();
    out(['ok' => true, 'report' => $r]);

/* ---- Tanımlamalar ---- */
case 'list_save': // technicians | accessories
    require_user($db);
    $t = s('table');
    if (!in_array($t, ['technicians', 'accessories'], true)) fail('Geçersiz liste');
    $id = (int)p('id', 0); $name = s('name');
    if ($name === '') fail('Ad boş olamaz.');
    if ($id) $db->prepare("UPDATE $t SET name=? WHERE id=?")->execute([$name, $id]);
    else $db->prepare("INSERT INTO $t(name) VALUES(?)")->execute([$name]);
    out(['ok' => true]);

case 'list_delete':
    require_user($db);
    $t = s('table');
    if (!in_array($t, ['technicians', 'accessories'], true)) fail('Geçersiz liste');
    $db->prepare("DELETE FROM $t WHERE id=?")->execute([(int)p('id')]);
    out(['ok' => true]);

case 'status_save':
    require_user($db);
    $id = (int)p('id', 0);
    $kind = s('kind', 'active');
    if (!in_array($kind, ['active', 'waiting', 'done', 'delivered', 'returned', 'warranty'], true)) $kind = 'active';
    $vals = [s('name'), s('color', '#6c757d'), $kind, (int)p('sort', 0)];
    if ($vals[0] === '') fail('Durum adı boş olamaz.');
    if ($id) $db->prepare('UPDATE statuses SET name=?, color=?, kind=?, sort=? WHERE id=?')->execute(array_merge($vals, [$id]));
    else $db->prepare('INSERT INTO statuses(name,color,kind,sort) VALUES(?,?,?,?)')->execute($vals);
    out(['ok' => true]);

case 'status_delete':
    require_user($db);
    $id = (int)p('id');
    $used = (int)$db->query('SELECT COUNT(*) FROM devices WHERE status_id=' . $id)->fetchColumn()
          + (int)$db->query('SELECT COUNT(DISTINCT device_id) FROM history WHERE status_id=' . $id)->fetchColumn();
    if ($used) fail("Bu durum $used cihazda kullanılıyor, silinemez.");
    $db->prepare('DELETE FROM statuses WHERE id=?')->execute([$id]);
    out(['ok' => true]);

case 'settings_save':
    require_admin($db);
    $st = $db->prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)');
    foreach (['shop_name', 'shop_sub', 'shop_phone', 'shop_address', 'receipt_note', 'wa_template'] as $k) {
        if (array_key_exists($k, input())) $st->execute([$k, s($k)]);
    }
    out(['ok' => true]);

/* ---- Kullanıcılar ---- */
case 'users':
    require_admin($db);
    out(['ok' => true, 'items' => $db->query('SELECT id,username,name,is_admin,created FROM users ORDER BY id')->fetchAll()]);

case 'user_save':
    require_admin($db);
    $id = (int)p('id', 0); $un = s('username'); $name = s('name'); $pw = s('password'); $adm = p('is_admin') ? 1 : 0;
    if (strlen($un) < 3) fail('Kullanıcı adı en az 3 karakter olmalı.');
    if ($id) {
        $db->prepare('UPDATE users SET username=?, name=?, is_admin=? WHERE id=?')->execute([$un, $name, $adm, $id]);
        if ($pw !== '') {
            if (strlen($pw) < 6) fail('Şifre en az 6 karakter olmalı.');
            $db->prepare('UPDATE users SET pass=? WHERE id=?')->execute([password_hash($pw, PASSWORD_DEFAULT), $id]);
            $db->prepare('DELETE FROM tokens WHERE user_id=?')->execute([$id]);
        }
    } else {
        if (strlen($pw) < 6) fail('Şifre en az 6 karakter olmalı.');
        $db->prepare('INSERT INTO users(username,name,pass,is_admin,created) VALUES(?,?,?,?,?)')->execute([$un, $name ?: $un, password_hash($pw, PASSWORD_DEFAULT), $adm, now()]);
    }
    out(['ok' => true]);

case 'user_delete':
    $me = require_admin($db);
    $id = (int)p('id');
    if ($id === (int)$me['id']) fail('Kendi hesabınızı silemezsiniz.');
    $db->prepare('DELETE FROM users WHERE id=?')->execute([$id]);
    out(['ok' => true]);

case 'password':
    $u = require_user($db);
    $st = $db->prepare('SELECT pass FROM users WHERE id=?'); $st->execute([$u['id']]);
    if (!password_verify(s('old'), $st->fetchColumn())) fail('Mevcut şifre hatalı.');
    if (strlen(s('new')) < 6) fail('Yeni şifre en az 6 karakter olmalı.');
    $db->prepare('UPDATE users SET pass=? WHERE id=?')->execute([password_hash(s('new'), PASSWORD_DEFAULT), $u['id']]);
    out(['ok' => true]);

case 'backup': // veritabanı dosyasını indir
    require_admin($db);
    $db->exec('PRAGMA wal_checkpoint(FULL)');
    header('Content-Type: application/octet-stream');
    header('Content-Disposition: attachment; filename="servis-yedek-' . date('Y-m-d-His') . '.db"');
    header('Content-Length: ' . filesize(DB_FILE));
    readfile(DB_FILE);
    exit;

default:
    fail('Bilinmeyen işlem: ' . $action, 404);
}
