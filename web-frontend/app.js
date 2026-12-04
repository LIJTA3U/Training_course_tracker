(() => {
  const API_BASE = ''; 

  const state = {
    token: localStorage.getItem('ct_token') || '',
    userId: localStorage.getItem('ct_user_id') || null,
    username: localStorage.getItem('ct_username') || '',
  };

  function setUser(id, username) {
    state.userId = id;
    state.username = username;
    localStorage.setItem('ct_user_id', String(id));
    localStorage.setItem('ct_username', username);
  }

  const authSection = document.getElementById('auth');
  const coursesSection = document.getElementById('courses');
  const progressSection = document.getElementById('progress');

  const btnRegister = document.getElementById('btnRegister');
  const btnLogin = document.getElementById('btnLogin');
  const btnLogout = document.getElementById('btnLogout');
  const authMsg = document.getElementById('authMsg');
  const userInfo = document.getElementById('userInfo');

  const coursesList = document.getElementById('coursesList');
  const coursesMsg = document.getElementById('coursesMsg');
  const progressList = document.getElementById('progressList');
  const progressMsg = document.getElementById('progressMsg');

  function setMsg(el, text, ok = false) {
    el.textContent = text;
    el.className = 'msg ' + (ok ? 'ok' : '');
  }

  function authHeaders() {
    return state.token ? { Authorization: `Bearer ${state.token}` } : {};
  }

  async function api(path, options = {}) {
    const res = await fetch(`${API_BASE}${path}`, {
      headers: { 'Content-Type': 'application/json', ...authHeaders(), ...options.headers },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function showAuth() {
    authSection.style.display = 'block';
    coursesSection.style.display = 'none';
    progressSection.style.display = 'none';
    btnLogout.style.display = 'none';
    userInfo.textContent = '';
  }

  function showApp() {
    authSection.style.display = 'none';
    coursesSection.style.display = 'block';
    progressSection.style.display = 'block';
    btnLogout.style.display = 'inline-block';
    userInfo.textContent = `Вы вошли как ${state.username}`;
    loadCourses();
    loadProgress();
  }

  btnRegister.addEventListener('click', async () => {
    const username = document.getElementById('regUsername').value.trim();
    const password = document.getElementById('regPassword').value;
    try {
      await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) });
      setMsg(authMsg, 'Регистрация прошла успешно. Теперь войдите.', true);
    } catch (err) {
      setMsg(authMsg, err.message);
    }
  });

  btnLogin.addEventListener('click', async () => {
    const username = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value;
    try {
      const { token, user } = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      state.token = token;
      setUser(user.id, user.username);
      localStorage.setItem('ct_token', token);
      showApp();
    } catch (err) {
      setMsg(authMsg, err.message);
    }
  });

  btnLogout.addEventListener('click', () => {
    state.token = '';
    state.userId = null;
    state.username = '';
    localStorage.removeItem('ct_token');
    localStorage.removeItem('ct_user_id');
    localStorage.removeItem('ct_username');
    showAuth();
  });

  if (state.token) {
    api('/api/auth/me').then((user) => {
      setUser(user.id, user.username);
      showApp();
    }).catch(() => showAuth());
  } else {
    showAuth();
  }

  // Добавление курса (CREATE)
  const btnAddCourse = document.getElementById('btnAddCourse');
  let addingCourse = false;
  if (btnAddCourse) {
    btnAddCourse.addEventListener('click', async () => {
      if (addingCourse) return;
      const name = document.getElementById('newCourseName').value.trim();
      const hours = parseInt(document.getElementById('newCourseHours').value, 10) || 0;
      const lessons = parseInt(document.getElementById('newCourseLessons').value, 10) || 1;
      if (!name) { setMsg(coursesMsg, 'Введите название курса'); return; }

      addingCourse = true;
      btnAddCourse.disabled = true;
      try {
        await api('/api/courses', {
          method: 'POST',
          body: JSON.stringify({ name, totalHours: hours, completedHours: 0, completed: false, totalLessons: Math.max(1, lessons) }),
        });
        document.getElementById('newCourseName').value = '';
        document.getElementById('newCourseHours').value = '';
        document.getElementById('newCourseLessons').value = '';
        setMsg(coursesMsg, `Курс «${escapeHtml(name)}» добавлен`, true);
        await loadCourses();
      } catch (err) {
        setMsg(coursesMsg, err.message);
      } finally {
        addingCourse = false;
        btnAddCourse.disabled = false;
      }
    });
  }

  async function loadCourses() {
    try {
      const courses = await api('/api/courses');

      // Узнаём, на какие курсы записан пользователь и его прогресс.
      let enrolledIds = [];
      let userProgress = [];
      try {
        const p = await api('/api/progress/me');
        enrolledIds = (p.enrolledCourses ?? []).map(Number);
        userProgress = p.courses ?? [];
      } catch {
        // пользователь не залогинен — все кнопки «Записаться»
      }

      coursesList.innerHTML = courses.map((c) => {
        const id = c.Id ?? c.id;
        const name = c.Name ?? c.name;
        const total = c.TotalHours ?? c.totalHours ?? 0;
        const done = c.CompletedHours ?? c.completedHours ?? 0;
        const lessons = c.TotalLessons ?? c.totalLessons ?? 0;
        const completed = c.Completed ?? c.completed ?? false;
        const pct = total ? Math.round((done / total) * 100) : 0;

        const enrolled = enrolledIds.includes(Number(id));
        const userSummary = userProgress.find((s) => Number(s.courseId) === Number(id));
        const allDone = completed || (userSummary && userSummary.progressPercent >= 100);

        const btnClass = allDone ? 'done' : (enrolled ? 'enrolled' : '');
        const btnLabel = allDone ? 'Уже пройден' : (enrolled ? 'Вы записаны' : 'Записаться');

        return `
          <div class="course-card" data-id="${id}">
            <div class="course-tools">
              <button class="icon-btn edit" data-id="${id}" title="Редактировать курс">✏️</button>
              <button class="icon-btn danger delete" data-id="${id}" title="Удалить курс">🗑️</button>
            </div>
            <h3>${escapeHtml(name)}</h3>
            <div class="meta">${done} / ${total} часов · ${lessons} уроков${completed ? ' · пройден' : ''}</div>
            <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
            <button class="enroll ${btnClass}" data-id="${id}" data-enrolled="${enrolled}" data-done="${allDone}">${btnLabel}</button>
          </div>
        `;
      }).join('');

      // Запись на курс
      coursesList.querySelectorAll('button.enroll').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.dataset.done === 'true' || btn.dataset.enrolled === 'true') return;
          const courseId = btn.dataset.id;
          try {
            const body = { courseId: Number(courseId) };
            if (state.userId) body.userId = state.userId;
            await api('/api/progress/enroll', { method: 'POST', body: JSON.stringify(body) });
            setMsg(coursesMsg, 'Вы записаны на курс. Теперь отмечайте пройденные уроки в разделе «Мой прогресс».', true);
            loadCourses();
            loadProgress();
          } catch (err) {
            if (err.message.includes('already enrolled')) {
              setMsg(coursesMsg, 'Вы уже записаны на этот курс', true);
              loadCourses();
            } else {
              setMsg(coursesMsg, err.message);
            }
          }
        });
      });

      // Редактирование курса (UPDATE)
      coursesList.querySelectorAll('button.icon-btn.edit').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = Number(btn.dataset.id);
          const course = courses.find((c) => Number(c.Id ?? c.id) === id);
          const curName = course ? (course.Name ?? course.name) : '';
          const curTotal = course ? (course.TotalHours ?? course.totalHours ?? 0) : 0;
          const curDone = course ? (course.CompletedHours ?? course.completedHours ?? 0) : 0;
          const curLessons = course ? (course.TotalLessons ?? course.totalLessons ?? 1) : 1;
          const newName = prompt('Название курса:', curName);
          if (newName === null) return;
          const newTotal = parseInt(prompt('Часов всего:', curTotal), 10) || 0;
          const newLessons = parseInt(prompt('Число уроков:', curLessons), 10) || 1;
          // CompletedHours пересчитывается сервером из прогресса уроков — не спрашиваем вручную.
          try {
            await api(`/api/courses/${id}`, {
              method: 'PUT',
              body: JSON.stringify({
                name: newName,
                totalHours: newTotal,
                completedHours: curDone,
                completed: curDone >= newTotal && newTotal > 0,
                totalLessons: Math.max(1, newLessons),
              }),
            });
            setMsg(coursesMsg, 'Курс обновлён', true);
            loadCourses();
            loadProgress();
          } catch (err) { setMsg(coursesMsg, err.message); }
        });
      });

      // Удаление курса (DELETE)
      coursesList.querySelectorAll('button.icon-btn.delete').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = Number(btn.dataset.id);
          if (!confirm('Удалить этот курс? Действие необратимо.')) return;
          try {
            await api(`/api/courses/${id}`, { method: 'DELETE' });
            setMsg(coursesMsg, 'Курс удалён', true);
            loadCourses();
            loadProgress();
          } catch (err) { setMsg(coursesMsg, err.message); }
        });
      });
    } catch (err) {
      setMsg(coursesMsg, err.message);
    }
  }

  async function loadProgress() {
    try {
      const data = await api('/api/progress/me');
      const enrolled = data.enrolledCourses ?? [];
      if (enrolled.length === 0) {
        progressList.innerHTML = '<p style="color:#6b7a8d">Вы пока не записаны ни на один курс.</p>';
        return;
      }

      const courses = await api('/api/courses').catch(() => []);
      const summaries = data.courses ?? [];
      progressList.innerHTML = enrolled.map((courseId) => {
        const course = courses.find((c) => Number(c.Id ?? c.id) === Number(courseId));
        const name = course ? (course.Name ?? course.name) : `Курс #${courseId}`;
        const summary = summaries.find((s) => Number(s.courseId) === Number(courseId)) ?? {};
        const done = summary.completedLessons ?? 0;
        const total = summary.totalLessons ?? 1;
        const pct = summary.progressPercent ?? 0;
        const allDone = done >= total;
        return `
          <div class="progress-row">
            <div class="progress-info">
              <div class="label">${escapeHtml(name)}</div>
              <div class="sub">Уроков пройдено: ${done} из ${total}</div>
              <div class="progress-bar-lg"><div class="progress-fill-lg" style="width:${pct}%"></div></div>
            </div>
            <div class="progress-pct">${pct}%</div>
            <button class="btn-outline mark-lesson" data-id="${courseId}" ${allDone ? 'disabled' : ''}>${allDone ? '✓ Все уроки пройдены' : '✓ Отметить урок'}</button>
          </div>
        `;
      }).join('');

      progressList.querySelectorAll('button.btn-outline.mark-lesson').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const courseId = Number(btn.dataset.id);
          try {
            const r = await api('/api/progress/lesson', {
              method: 'POST',
              body: JSON.stringify({ courseId }),
            });
            setMsg(progressMsg, r.allDone ? 'Курс пройден полностью!' : `Урок отмечен: ${r.completedLessons} из ${r.totalLessons}`, true);
            loadProgress();
            loadCourses();
          } catch (err) { setMsg(progressMsg, err.message); }
        });
      });
    } catch (err) {
      setMsg(progressMsg, err.message);
    }
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
})();