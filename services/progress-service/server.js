const express = require('express');
const { Pool } = require('pg');

const app = express();
app.use(express.json());

const PORT = parseInt(process.env.PORT || '3000', 10);
const AUTH_URL = process.env.AUTH_SERVICE_URL || 'http://auth-service:3000';
const COURSE_URL = process.env.COURSE_SERVICE_URL || 'http://course-service:8080';

const pool = new Pool({
  host: process.env.PGHOST || 'db',
  port: parseInt(process.env.PGPORT || '5432', 10),
  database: process.env.PGDATABASE || 'coursetracker',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || 'postgres',
});

// Таблицы создаются при старте и сохраняются в volume db_data.
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS enrollments (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      course_id INTEGER NOT NULL,
      enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, course_id)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lesson_progress (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      course_id INTEGER NOT NULL,
      lesson_id INTEGER NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, course_id, lesson_id)
    )
  `);
}

// Число уроков хранится в курсе (TotalLessons). Fallback — ceil(часы/10).
async function totalLessons(courseId) {
  const res = await fetch(`${COURSE_URL}/api/courses/${courseId}`);
  if (!res.ok) return null;
  const course = await res.json();
  const stored = Number(course.totalLessons ?? course.TotalLessons ?? 0);
  if (stored > 0) return stored;
  const hours = Number(course.totalHours ?? course.TotalHours ?? 0);
  return Math.max(1, Math.ceil(hours / 10));
}

// Удаляет устаревшие записи с lesson_id больше лимита.
async function cleanupStaleLessons(userId, courseId, limit) {
  await pool.query(
    'DELETE FROM lesson_progress WHERE user_id = $1 AND course_id = $2 AND lesson_id > $3',
    [userId, courseId, limit],
  );
}

// Глобальная очистка всех устаревших записей (запускается при старте и при первом запросе).
let cleanupDone = false;
async function cleanupAllStaleLessons() {
  if (cleanupDone) return;
  try {
    const res = await fetch(`${COURSE_URL}/api/courses`);
    if (!res.ok) return;
    const courses = await res.json();
    for (const c of courses) {
      const id = Number(c.id ?? c.Id);
      const stored = Number(c.totalLessons ?? c.TotalLessons ?? 0);
      const hours = Number(c.totalHours ?? c.TotalHours ?? 0);
      const limit = stored > 0 ? stored : Math.max(1, Math.ceil(hours / 10));
      await pool.query(
        'DELETE FROM lesson_progress WHERE course_id = $1 AND lesson_id > $2',
        [id, limit],
      );
    }
    cleanupDone = true;
    console.log('cleanupAllStaleLessons completed');
  } catch (err) {
    console.warn('cleanup skipped:', err.message);
  }
}

// Синхронизация CompletedHours в course-service при изменении прогресса уроков.
async function syncCourseHours(courseId, completedLessons, totalLessons) {
  try {
    const res = await fetch(`${COURSE_URL}/api/courses/${courseId}`);
    if (!res.ok) return;
    const course = await res.json();
    const totalHours = Number(course.totalHours ?? course.TotalHours ?? 0);
    const completedHours = Math.round((completedLessons / totalLessons) * totalHours);
    await fetch(`${COURSE_URL}/api/courses/${courseId}/progress`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completedHours }),
    });
  } catch (err) {
    console.warn('syncCourseHours skipped:', err.message);
  }
}

// HTTP-проверка пользователя через auth-service
async function userExists(userId) {
  const res = await fetch(`${AUTH_URL}/api/auth/users/${userId}`);
  return res.ok;
}

// Получение userId из JWT через auth-service
async function userIdFromToken(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const res = await fetch(`${AUTH_URL}/api/auth/me`, { headers: { Authorization: header } });
  if (!res.ok) return null;
  const user = await res.json();
  return user.id;
}

// Курсы, на которые записан пользователь
app.get('/api/progress/courses', async (req, res) => {
  const userId = Number(req.query.userId);
  if (!userId) return res.status(400).json({ error: 'userId is required' });
  try {
    const result = await pool.query(
      'SELECT user_id AS "userId", course_id AS "courseId", enrolled_at AS "enrolledAt" FROM enrollments WHERE user_id = $1 ORDER BY enrolled_at',
      [userId],
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Запись на курс
app.post('/api/progress/enroll', async (req, res) => {
  let { userId, courseId } = req.body;
  if (!userId) userId = await userIdFromToken(req);
  userId = Number(userId);
  courseId = Number(courseId);
  if (!userId || !courseId) {
    return res.status(400).json({ error: 'userId and courseId are required' });
  }
  try {
    if (!(await userExists(userId))) {
      return res.status(404).json({ error: 'user not found via auth-service' });
    }
    const courseRes = await fetch(`${COURSE_URL}/api/courses/${courseId}`);
    if (!courseRes.ok) {
      return res.status(404).json({ error: 'course not found via course-service' });
    }
    const result = await pool.query(
      `INSERT INTO enrollments (user_id, course_id) VALUES ($1, $2)
       ON CONFLICT (user_id, course_id) DO NOTHING
       RETURNING user_id AS "userId", course_id AS "courseId", enrolled_at AS "enrolledAt"`,
      [userId, courseId],
    );
    if (result.rows.length === 0) {
      return res.status(409).json({ error: 'already enrolled in this course' });
    }
    // Начинаем с чистого прогресса (на случай старых записей с этим course_id).
    await pool.query('DELETE FROM lesson_progress WHERE user_id = $1 AND course_id = $2', [userId, courseId]);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Отметка СЛЕДУЮЩЕГО урока как пройденного (с лимитом по числу уроков курса).
app.post('/api/progress/lesson', async (req, res) => {
  let { userId, courseId } = req.body;
  if (!userId) userId = await userIdFromToken(req);
  userId = Number(userId);
  courseId = Number(courseId);
  if (!userId || !courseId) {
    return res.status(400).json({ error: 'userId and courseId are required' });
  }
  try {
    if (!(await userExists(userId))) {
      return res.status(404).json({ error: 'user not found via auth-service' });
    }
    const limit = await totalLessons(courseId);
    if (limit === null) {
      return res.status(404).json({ error: 'course not found via course-service' });
    }
    await cleanupStaleLessons(userId, courseId, limit);

    const doneRes = await pool.query(
      'SELECT COUNT(*)::int AS n FROM lesson_progress WHERE user_id = $1 AND course_id = $2 AND completed = true',
      [userId, courseId],
    );
    const done = doneRes.rows[0].n;

    if (done >= limit) {
      await syncCourseHours(courseId, done, limit);
      return res.json({
        userId,
        courseId,
        completedLessons: done,
        totalLessons: limit,
        progressPercent: 100,
        allDone: true,
      });
    }

    const lessonId = done + 1;
    await pool.query(
      `INSERT INTO lesson_progress (user_id, course_id, lesson_id, completed)
       VALUES ($1, $2, $3, true)
       ON CONFLICT (user_id, course_id, lesson_id)
       DO UPDATE SET completed = true, updated_at = NOW()`,
      [userId, courseId, lessonId],
    );

    const pct = Math.round(((done + 1) / limit) * 100);
    await syncCourseHours(courseId, done + 1, limit);
    res.json({
      userId,
      courseId,
      completedLessons: done + 1,
      totalLessons: limit,
      progressPercent: pct,
      allDone: done + 1 >= limit,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Удаление всех записей прогресса для курса (вызывается course-service при удалении курса)
app.delete('/api/progress/course/:courseId', async (req, res) => {
  const courseId = Number(req.params.courseId);
  try {
    await pool.query('DELETE FROM enrollments WHERE course_id = $1', [courseId]);
    await pool.query('DELETE FROM lesson_progress WHERE course_id = $1', [courseId]);
    res.json({ deleted: true, courseId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Прогресс пользователя (по токену или по userId в пути)
app.get('/api/progress/me', async (req, res) => {
  const userId = await userIdFromToken(req);
  if (!userId) return res.status(401).json({ error: 'missing or invalid token' });
  await cleanupAllStaleLessons();
  await sendProgress(userId, res);
});

app.get('/api/progress/:userId', async (req, res) => {
  await cleanupAllStaleLessons();
  await sendProgress(Number(req.params.userId), res);
});

async function sendProgress(userId, res) {
  try {
    const enrollRes = await pool.query(
      'SELECT course_id AS "courseId" FROM enrollments WHERE user_id = $1 ORDER BY course_id',
      [userId],
    );
    // Показываем только курсы, которые ещё существуют в course-service.
    let enrolledCourseIds = enrollRes.rows.map((r) => r.courseId);
    const courseCheck = await Promise.all(enrolledCourseIds.map(async (id) => {
      const res = await fetch(`${COURSE_URL}/api/courses/${id}`);
      return { id, exists: res.ok };
    }));
    enrolledCourseIds = courseCheck.filter((c) => c.exists).map((c) => c.id);

    // Сначала собираем summary для каждого курса
    const summary = await Promise.all(enrolledCourseIds.map(async (courseId) => {
      const limit = (await totalLessons(courseId)) ?? 1;
      await cleanupStaleLessons(userId, courseId, limit);
      const doneRes = await pool.query(
        'SELECT COUNT(*)::int AS n FROM lesson_progress WHERE user_id = $1 AND course_id = $2 AND completed = true',
        [userId, courseId],
      );
      const done = Math.min(doneRes.rows[0].n, limit);
      return {
        courseId,
        completedLessons: done,
        totalLessons: limit,
        progressPercent: Math.min(100, Math.round((done / limit) * 100)),
      };
    }));

    // Возвращаем только уроки в пределах лимита для каждого курса
    const lessonsRes = await pool.query(
      `SELECT course_id AS "courseId", lesson_id AS "lessonId", completed,
              updated_at AS "updated_at" FROM lesson_progress WHERE user_id = $1 ORDER BY course_id, lesson_id`,
      [userId],
    );
    const validLessons = lessonsRes.rows.filter((l) => {
      const s = summary.find((s2) => Number(s2.courseId) === Number(l.courseId));
      return s && Number(l.lessonId) <= Number(s.totalLessons);
    });

    res.json({
      userId,
      enrolledCourses: enrolledCourseIds,
      lessons: validLessons,
      courses: summary,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'progress' }));

initDb()
  .then(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`progress-service listening on :${PORT}`);
    });
    setTimeout(cleanupAllStaleLessons, 3000);
  })
  .catch((err) => {
    console.error('Failed to init database:', err);
    process.exit(1);
  });
