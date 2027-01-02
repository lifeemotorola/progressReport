(() => {
    'use strict';

    const API_BASE_URL = window.location.origin;
    const STATUS_LABELS = {
        present: 'Present',
        absent: 'Absent',
        late: 'Late',
        excused: 'Excused'
    };
    const byId = id => document.getElementById(id);
    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
    const today = () => new Date().toISOString().slice(0, 10);
    const statusLabel = status => STATUS_LABELS[status] || String(status || 'Unknown');
    const onReady = callback => {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', callback);
        else callback();
    };

    function renderStudent(payload = {}) {
        clearStudent();

        const attendance = Array.isArray(payload.attendance) ? payload.attendance : [];
        const announcements = Array.isArray(payload.announcements) ? payload.announcements : [];
        const counts = { present: 0, absent: 0, late: 0, excused: 0 };
        attendance.forEach(record => {
            if (Object.prototype.hasOwnProperty.call(counts, record.status)) counts[record.status] += 1;
        });
        const attendanceRows = attendance.slice(0, 20).map(record => `
            <tr class="border-t border-gray-100">
                <td class="px-4 py-3 text-sm text-gray-700">${escapeHtml(record.date)}</td>
                <td class="px-4 py-3 text-sm font-medium text-gray-800">${escapeHtml(statusLabel(record.status))}</td>
                <td class="px-4 py-3 text-sm text-gray-600">${escapeHtml(record.note || '—')}</td>
            </tr>`).join('');
        const announcementCards = announcements.map(record => `
            <article class="border border-indigo-100 bg-indigo-50/50 rounded-lg p-4">
                <div class="flex flex-wrap items-center gap-2 mb-2">
                    <h4 class="font-bold text-gray-900">${escapeHtml(record.title)}</h4>
                    ${record.className ? `<span class="text-xs bg-white text-indigo-700 px-2 py-1 rounded">${escapeHtml(record.className)}</span>` : ''}
                </div>
                <p class="text-sm text-gray-700 whitespace-pre-wrap">${escapeHtml(record.body)}</p>
                <p class="text-xs text-gray-500 mt-2">${escapeHtml(record.createdAt || '')}</p>
            </article>`).join('');

        const modal = document.createElement('div');
        modal.id = 'student-classroom-modal';
        modal.className = 'no-print fixed inset-0 bg-gray-900/60 z-[70] overflow-y-auto p-4 fade-in flex items-start justify-center';
        modal.setAttribute('role', 'alertdialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'student-classroom-title');
        modal.setAttribute('aria-describedby', 'student-classroom-description');
        modal.innerHTML = `
            <div class="relative w-full max-w-3xl my-4 bg-white rounded-2xl shadow-2xl p-4 sm:p-6">
                <div class="flex justify-between items-start gap-4 border-b border-gray-200 pb-4">
                    <div>
                        <h2 id="student-classroom-title" class="text-xl font-bold text-gray-900 flex items-center gap-2">
                            <i class="fa-solid fa-chalkboard-user text-indigo-600"></i> Attendance &amp; Announcements
                        </h2>
                        <p id="student-classroom-description" class="text-sm text-gray-500 mt-1">Your latest attendance and class updates.</p>
                    </div>
                    <button type="button" data-student-classroom-close class="text-gray-400 hover:text-gray-700 text-2xl leading-none cursor-pointer" aria-label="Close attendance and announcements">×</button>
                </div>
                <div class="mt-4">
                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
                        ${Object.keys(counts).map(status => `
                            <div class="bg-white border border-gray-200 rounded-lg p-3 text-center">
                                <div class="text-xs uppercase tracking-wide text-gray-500">${escapeHtml(statusLabel(status))}</div>
                                <div class="text-xl font-bold text-gray-800">${counts[status]}</div>
                            </div>`).join('')}
                    </div>
                    <h3 class="font-bold text-gray-800 mb-3">Attendance history</h3>
                    <div class="overflow-x-auto border border-gray-200 rounded-lg mb-6">
                        <table class="min-w-full divide-y divide-gray-200">
                            <thead class="bg-gray-50"><tr>
                                <th class="px-4 py-2 text-left text-xs font-bold text-gray-500 uppercase">Date</th>
                                <th class="px-4 py-2 text-left text-xs font-bold text-gray-500 uppercase">Status</th>
                                <th class="px-4 py-2 text-left text-xs font-bold text-gray-500 uppercase">Note</th>
                            </tr></thead>
                            <tbody>${attendanceRows || '<tr><td colspan="3" class="px-4 py-5 text-center text-sm text-gray-500">No attendance recorded yet.</td></tr>'}</tbody>
                        </table>
                    </div>
                    <h3 class="font-bold text-gray-800 mb-3">Class announcements</h3>
                    <div class="space-y-3">${announcementCards || '<p class="text-sm text-gray-500">No class announcements yet.</p>'}</div>
                </div>
                <div class="mt-5 flex justify-end">
                    <button type="button" data-student-classroom-close class="bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg px-5 py-2 font-medium cursor-pointer">Close</button>
                </div>
            </div>`;
        document.body.appendChild(modal);

        const closeModal = () => modal.remove();
        modal.querySelectorAll('[data-student-classroom-close]').forEach(button => {
            button.addEventListener('click', closeModal);
        });
        modal.addEventListener('click', event => {
            if (event.target === modal) closeModal();
        });
        modal.addEventListener('keydown', event => {
            if (event.key === 'Escape') closeModal();
        });
        const closeButton = modal.querySelector('[data-student-classroom-close]');
        if (closeButton) closeButton.focus();
    }

    function clearStudent() {
        const modal = byId('student-classroom-modal');
        if (modal) modal.remove();
        // Remove the old embedded section if an older page instance is reused.
        const legacySection = byId('student-classroom-section');
        if (legacySection) legacySection.remove();
    }

    // The student report does not use Firebase. Its data comes from the
    // server-verified name-and-ID portal response instead.
    window.Classroom = { renderStudent, clearStudent };

    function initializeStaffInterface() {
        const adminPage = Boolean(byId('admin-dashboard-section'));
        const superadminPage = Boolean(byId('dashboard-section'));
        if (!adminPage && !superadminPage) return;

        let modal = null;
        const state = {
            students: [],
            instructors: [],
            attendance: [],
            announcements: [],
            guardians: [],
            editingGuardianId: null,
            guardianRequest: 0,
            isSuperAdmin: superadminPage,
            user: null
        };

        function setMessage(message, type = '') {
            const element = byId('classroom-staff-message');
            if (!element) return;
            element.textContent = message || '';
            element.className = type === 'error'
                ? 'mb-4 text-sm text-red-600'
                : type === 'success' ? 'mb-4 text-sm text-green-600' : 'mb-4 text-sm text-gray-500';
        }

        async function staffApi(path, options = {}) {
            if (!window.firebase || !window.firebase.auth) throw new Error('Please sign in again.');
            const firebaseAuth = window.firebase.auth();
            const user = firebaseAuth.currentUser;
            if (!user) throw new Error('Please sign in again.');
            const token = await user.getIdToken();
            const headers = { ...(options.headers || {}), Authorization: `Bearer ${token}` };
            if (options.body) headers['Content-Type'] = 'application/json';
            const response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status}).`);
            state.user = user;
            return data;
        }

        function ensureModal() {
            if (modal) return modal;
            modal = document.createElement('div');
            modal.id = 'classroom-staff-modal';
            modal.className = 'hidden fixed inset-0 bg-gray-900/60 z-[70] overflow-y-auto p-4 fade-in flex items-start justify-center';
            modal.innerHTML = `
                <div class="relative w-full max-w-6xl my-4 bg-white rounded-2xl shadow-2xl p-4 sm:p-6">
                    <div class="flex justify-between items-start gap-4 border-b border-gray-200 pb-4 mb-4">
                        <div>
                            <h2 class="text-xl font-bold text-gray-900">Classroom &amp; Parent Notifications</h2>
                            <p class="text-sm text-gray-500 mt-1">Manage classroom records, class updates, and staff-managed parent/guardian email contacts.</p>
                        </div>
                        <button type="button" data-classroom-close class="text-gray-400 hover:text-gray-700 text-2xl leading-none cursor-pointer" aria-label="Close classroom manager">×</button>
                    </div>
                    <p id="classroom-staff-message" class="mb-4 text-sm text-gray-500"></p>
                    <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        <section class="border border-gray-200 rounded-xl p-4">
                            <h3 class="text-lg font-bold text-gray-800 mb-4"><i class="fa-solid fa-calendar-check text-indigo-600 mr-2"></i>Attendance</h3>
                            <label class="block text-sm font-medium text-gray-700 mb-1" for="classroom-attendance-student">Student</label>
                            <select id="classroom-attendance-student" class="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white mb-3"></select>
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                                <label class="text-sm font-medium text-gray-700">Date
                                    <input type="date" id="classroom-attendance-date" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 bg-white">
                                </label>
                                <label class="text-sm font-medium text-gray-700">Status
                                    <select id="classroom-attendance-status" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 bg-white">
                                        <option value="present">Present</option><option value="absent">Absent</option>
                                        <option value="late">Late</option><option value="excused">Excused</option>
                                    </select>
                                </label>
                            </div>
                            <label class="block text-sm font-medium text-gray-700 mb-1" for="classroom-attendance-note">Note (optional)</label>
                            <input id="classroom-attendance-note" maxlength="500" class="w-full border border-gray-300 rounded-lg px-3 py-2 mb-3" placeholder="Reason or additional detail">
                            <button type="button" id="classroom-save-attendance" class="w-full bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg px-4 py-2 font-medium cursor-pointer">Save attendance</button>
                            <div id="classroom-attendance-summary" class="grid grid-cols-4 gap-2 my-4 text-center"></div>
                            <div class="overflow-x-auto border border-gray-200 rounded-lg">
                                <table class="min-w-full divide-y divide-gray-200"><thead class="bg-gray-50"><tr>
                                    <th class="px-3 py-2 text-left text-xs font-bold text-gray-500 uppercase">Date</th>
                                    <th class="px-3 py-2 text-left text-xs font-bold text-gray-500 uppercase">Status</th>
                                    <th class="px-3 py-2 text-left text-xs font-bold text-gray-500 uppercase">Note</th>
                                    <th class="px-3 py-2 text-left text-xs font-bold text-gray-500 uppercase">Marked by</th>
                                </tr></thead><tbody id="classroom-attendance-body"></tbody></table>
                            </div>
                        </section>
                        <section class="border border-gray-200 rounded-xl p-4">
                            <h3 class="text-lg font-bold text-gray-800 mb-4"><i class="fa-solid fa-bullhorn text-indigo-600 mr-2"></i>Class announcements</h3>
                            <label id="classroom-sponsor-label" class="block text-sm font-medium text-gray-700 mb-1" for="classroom-announcement-sponsor">Instructor / class group</label>
                            <select id="classroom-announcement-sponsor" class="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white mb-3"></select>
                            <label class="block text-sm font-medium text-gray-700 mb-1" for="classroom-announcement-class">Class (optional; blank for the whole group)</label>
                            <input id="classroom-announcement-class" maxlength="100" class="w-full border border-gray-300 rounded-lg px-3 py-2 mb-3" placeholder="e.g. Grade 5A">
                            <label class="block text-sm font-medium text-gray-700 mb-1" for="classroom-announcement-title">Title</label>
                            <input id="classroom-announcement-title" maxlength="120" class="w-full border border-gray-300 rounded-lg px-3 py-2 mb-3" placeholder="Announcement title">
                            <label class="block text-sm font-medium text-gray-700 mb-1" for="classroom-announcement-body">Message</label>
                            <textarea id="classroom-announcement-body" maxlength="5000" rows="5" class="w-full border border-gray-300 rounded-lg px-3 py-2 mb-3" placeholder="Write the class update"></textarea>
                            <button type="button" id="classroom-create-announcement" class="w-full bg-teal-600 hover:bg-teal-700 text-white rounded-lg px-4 py-2 font-medium cursor-pointer">Publish announcement</button>
                            <div id="classroom-announcement-list" class="space-y-3 mt-5"></div>
                        </section>
                    </div>
                    <section class="border border-gray-200 rounded-xl p-4 mt-6" aria-labelledby="classroom-guardians-title">
                        <div class="flex flex-wrap justify-between items-start gap-2 mb-4">
                            <div>
                                <h3 id="classroom-guardians-title" class="text-lg font-bold text-gray-800"><i class="fa-solid fa-envelope text-indigo-600 mr-2"></i>Parent &amp; guardian email contacts</h3>
                                <p class="text-sm text-gray-500 mt-1">Staff manage these contacts. Emails are sent for attendance changes, announcement updates, and report-card changes. No parent account is required.</p>
                            </div>
                            <span id="classroom-guardian-student" class="text-sm font-medium text-indigo-700"></span>
                        </div>
                        <div class="grid grid-cols-1 md:grid-cols-3 gap-3 mb-3">
                            <label class="block text-sm font-medium text-gray-700" for="classroom-guardian-name">Name
                                <input id="classroom-guardian-name" maxlength="100" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 bg-white" placeholder="Parent or guardian name">
                            </label>
                            <label class="block text-sm font-medium text-gray-700" for="classroom-guardian-email">Email
                                <input type="email" id="classroom-guardian-email" maxlength="254" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 bg-white" placeholder="parent@example.com">
                            </label>
                            <label class="block text-sm font-medium text-gray-700" for="classroom-guardian-relationship">Relationship (optional)
                                <input id="classroom-guardian-relationship" maxlength="80" class="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 bg-white" placeholder="e.g. Mother">
                            </label>
                        </div>
                        <div class="flex flex-wrap gap-2 mb-4">
                            <button type="button" id="classroom-guardian-save" class="bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg px-4 py-2 font-medium cursor-pointer">Add contact</button>
                            <button type="button" id="classroom-guardian-cancel" class="hidden border border-gray-300 rounded-lg px-4 py-2 text-gray-700 cursor-pointer">Cancel edit</button>
                        </div>
                        <div id="classroom-guardian-list" class="space-y-3"></div>
                    </section>
                </div>`;
            document.body.appendChild(modal);

            modal.querySelector('[data-classroom-close]').addEventListener('click', () => modal.classList.add('hidden'));
            modal.addEventListener('click', event => {
                if (event.target === modal) modal.classList.add('hidden');
            });
            document.addEventListener('keydown', event => {
                if (event.key === 'Escape' && modal && !modal.classList.contains('hidden')) modal.classList.add('hidden');
            });
            byId('classroom-attendance-date').value = today();
            byId('classroom-attendance-student').addEventListener('change', loadSelectedStudent);
            byId('classroom-save-attendance').addEventListener('click', saveAttendance);
            byId('classroom-announcement-sponsor').addEventListener('change', loadAnnouncements);
            byId('classroom-create-announcement').addEventListener('click', createAnnouncement);
            byId('classroom-announcement-list').addEventListener('click', deleteAnnouncement);
            byId('classroom-guardian-save').addEventListener('click', saveGuardian);
            byId('classroom-guardian-cancel').addEventListener('click', resetGuardianForm);
            byId('classroom-guardian-list').addEventListener('click', handleGuardianAction);
            return modal;
        }

        function renderAttendance(summary) {
            const records = state.attendance;
            const counts = summary || { total: records.length, present: 0, absent: 0, late: 0, excused: 0 };
            byId('classroom-attendance-summary').innerHTML = Object.keys(STATUS_LABELS).map(status => `
                <div class="bg-gray-50 rounded-lg p-2"><div class="text-xs text-gray-500">${escapeHtml(statusLabel(status))}</div>
                <div class="font-bold text-gray-800">${counts[status] || 0}</div></div>`).join('');
            byId('classroom-attendance-body').innerHTML = records.length ? records.map(record => `
                <tr class="border-t border-gray-100">
                    <td class="px-3 py-2 text-sm text-gray-700">${escapeHtml(record.date)}</td>
                    <td class="px-3 py-2 text-sm font-medium text-gray-800">${escapeHtml(statusLabel(record.status))}</td>
                    <td class="px-3 py-2 text-sm text-gray-600">${escapeHtml(record.note || '—')}</td>
                    <td class="px-3 py-2 text-xs text-gray-500">${escapeHtml(record.markedByEmail || record.markedBy || '—')}</td>
                </tr>`).join('') : '<tr><td colspan="4" class="px-3 py-5 text-center text-sm text-gray-500">No attendance recorded for this student.</td></tr>';
        }

        async function loadAttendance() {
            const studentId = byId('classroom-attendance-student').value;
            if (!studentId) {
                state.attendance = [];
                renderAttendance();
                return;
            }
            try {
                const data = await staffApi(`/api/attendance?studentId=${encodeURIComponent(studentId)}`);
                state.attendance = data.attendance || [];
                renderAttendance(data.summary);
                setMessage('');
            } catch (error) {
                setMessage(error.message, 'error');
            }
        }

        function notificationSummary(result) {
            if (!result || !result.triggered) return '';
            return ` Email notifications: ${result.sent} sent${result.failed ? `, ${result.failed} failed` : ''}.`;
        }

        function resetGuardianForm() {
            state.editingGuardianId = null;
            byId('classroom-guardian-name').value = '';
            byId('classroom-guardian-email').value = '';
            byId('classroom-guardian-relationship').value = '';
            byId('classroom-guardian-save').textContent = 'Add contact';
            byId('classroom-guardian-cancel').classList.add('hidden');
        }

        function renderGuardians() {
            const studentId = byId('classroom-attendance-student').value;
            const student = state.students.find(item => item._id === studentId);
            byId('classroom-guardian-student').textContent = student
                ? `${student.name} (${student._id})`
                : 'Select a student above';
            const list = byId('classroom-guardian-list');
            list.innerHTML = state.guardians.length ? state.guardians.map(contact => `
                <article class="border border-gray-200 rounded-lg p-3">
                    <div class="flex flex-wrap justify-between items-start gap-2">
                        <div>
                            <h4 class="font-bold text-gray-800">${escapeHtml(contact.name)}</h4>
                            <p class="text-sm text-gray-600">${escapeHtml(contact.email)}</p>
                            ${contact.relationship ? `<p class="text-xs text-indigo-600 mt-1">${escapeHtml(contact.relationship)}</p>` : ''}
                        </div>
                        <div class="flex gap-2">
                            <button type="button" data-edit-guardian="${escapeHtml(contact._id)}" class="text-indigo-600 hover:text-indigo-800 text-sm cursor-pointer">Edit</button>
                            <button type="button" data-delete-guardian="${escapeHtml(contact._id)}" class="text-red-500 hover:text-red-700 text-sm cursor-pointer">Delete</button>
                        </div>
                    </div>
                </article>`).join('') : '<p class="text-sm text-gray-500">No parent/guardian contacts for this student.</p>';
        }

        async function loadSelectedStudent() {
            resetGuardianForm();
            await Promise.all([loadAttendance(), loadGuardians()]);
        }

        async function loadGuardians() {
            const requestId = ++state.guardianRequest;
            const studentId = byId('classroom-attendance-student').value;
            state.guardians = [];
            renderGuardians();
            if (!studentId) return;
            try {
                const data = await staffApi(`/api/students/${encodeURIComponent(studentId)}/guardians`);
                if (requestId !== state.guardianRequest) return;
                state.guardians = Array.isArray(data.guardians) ? data.guardians : [];
                renderGuardians();
            } catch (error) {
                if (requestId === state.guardianRequest) setMessage(error.message, 'error');
            }
        }

        async function saveGuardian() {
            const studentId = byId('classroom-attendance-student').value;
            if (!studentId) return setMessage('Select a student first.', 'error');
            const name = byId('classroom-guardian-name').value.trim();
            const email = byId('classroom-guardian-email').value.trim();
            if (!name || !email) return setMessage('Enter a contact name and email.', 'error');
            const editingId = state.editingGuardianId;
            try {
                await staffApi(editingId !== null
                    ? `/api/guardians/${encodeURIComponent(editingId)}`
                    : `/api/students/${encodeURIComponent(studentId)}/guardians`, {
                    method: editingId !== null ? 'PUT' : 'POST',
                    body: JSON.stringify({
                        name,
                        email,
                        relationship: byId('classroom-guardian-relationship').value.trim()
                    })
                });
                resetGuardianForm();
                setMessage(editingId !== null ? 'Contact updated.' : 'Contact added. Future events will email this contact.', 'success');
                await loadGuardians();
            } catch (error) {
                setMessage(error.message, 'error');
            }
        }

        async function handleGuardianAction(event) {
            const editButton = event.target.closest('[data-edit-guardian]');
            if (editButton) {
                const contact = state.guardians.find(item => String(item._id) === editButton.dataset.editGuardian);
                if (!contact) return;
                state.editingGuardianId = contact._id;
                byId('classroom-guardian-name').value = contact.name || '';
                byId('classroom-guardian-email').value = contact.email || '';
                byId('classroom-guardian-relationship').value = contact.relationship || '';
                byId('classroom-guardian-save').textContent = 'Save changes';
                byId('classroom-guardian-cancel').classList.remove('hidden');
                byId('classroom-guardian-name').focus();
                return;
            }
            const deleteButton = event.target.closest('[data-delete-guardian]');
            if (!deleteButton) return;
            if (!window.confirm('Delete this parent/guardian contact?')) return;
            try {
                await staffApi(`/api/guardians/${encodeURIComponent(deleteButton.dataset.deleteGuardian)}`, { method: 'DELETE' });
                if (String(state.editingGuardianId) === deleteButton.dataset.deleteGuardian) resetGuardianForm();
                setMessage('Contact deleted.', 'success');
                await loadGuardians();
            } catch (error) {
                setMessage(error.message, 'error');
            }
        }

        function renderAnnouncements() {
            const list = byId('classroom-announcement-list');
            list.innerHTML = state.announcements.length ? state.announcements.map(record => `
                <article class="border border-gray-200 rounded-lg p-3">
                    <div class="flex justify-between items-start gap-2">
                        <h4 class="font-bold text-gray-800">${escapeHtml(record.title)}</h4>
                        <button type="button" data-delete-announcement="${escapeHtml(record._id)}" class="text-red-500 hover:text-red-700 text-sm cursor-pointer" aria-label="Delete announcement">Delete</button>
                    </div>
                    ${record.className ? `<p class="text-xs text-indigo-600 mt-1">${escapeHtml(record.className)}</p>` : ''}
                    <p class="text-sm text-gray-600 whitespace-pre-wrap mt-2">${escapeHtml(record.body)}</p>
                    <p class="text-xs text-gray-400 mt-2">${escapeHtml(record.createdAt || '')}</p>
                </article>`).join('') : '<p class="text-sm text-gray-500">No announcements for this class group.</p>';
        }

        async function loadAnnouncements() {
            try {
                let path = '/api/announcements';
                if (state.isSuperAdmin) {
                    const sponsorId = byId('classroom-announcement-sponsor').value;
                    if (!sponsorId) {
                        state.announcements = [];
                        renderAnnouncements();
                        return;
                    }
                    path += `?sponsorId=${encodeURIComponent(sponsorId)}`;
                }
                const data = await staffApi(path);
                state.announcements = data.announcements || [];
                renderAnnouncements();
            } catch (error) {
                setMessage(error.message, 'error');
            }
        }

        async function loadStaffData() {
            setMessage('Loading classroom data…');
            try {
                const role = await staffApi('/api/auth/is-superadmin');
                state.isSuperAdmin = superadminPage || Boolean(role.isSuperAdmin);
                const studentData = await staffApi('/api/students');
                state.students = Array.isArray(studentData) ? studentData : [];
                if (state.isSuperAdmin) {
                    const instructorData = await staffApi('/api/instructors');
                    state.instructors = Array.isArray(instructorData) ? instructorData : [];
                }

                const studentSelect = byId('classroom-attendance-student');
                studentSelect.innerHTML = '<option value="">Select a student</option>' + state.students.map(student => `
                    <option value="${escapeHtml(student._id)}">${escapeHtml(student.name)} (${escapeHtml(student._id)}${student.isArchived ? ' — archived' : ''})</option>`).join('');
                byId('classroom-attendance-date').value = today();

                const sponsorSelect = byId('classroom-announcement-sponsor');
                if (state.isSuperAdmin) {
                    byId('classroom-sponsor-label').classList.remove('hidden');
                    sponsorSelect.classList.remove('hidden');
                    const fallbackSponsors = [...new Set(state.students.map(student => student.sponsorId).filter(Boolean))];
                    const instructors = state.instructors.length ? state.instructors.map(instructor => ({
                        instructorId: instructor.instructorId,
                        name: instructor.name || instructor.email || instructor.instructorId
                    })) : fallbackSponsors.map(id => ({ instructorId: id, name: id }));
                    sponsorSelect.innerHTML = '<option value="">Select an instructor</option>' + instructors.map(instructor => `
                        <option value="${escapeHtml(instructor.instructorId)}">${escapeHtml(instructor.name)}</option>`).join('');
                } else {
                    byId('classroom-sponsor-label').classList.add('hidden');
                    sponsorSelect.classList.add('hidden');
                    sponsorSelect.innerHTML = '';
                }
                setMessage('');
                renderGuardians();
                await Promise.all([loadAttendance(), loadAnnouncements(), loadGuardians()]);
            } catch (error) {
                setMessage(error.message, 'error');
            }
        }

        async function saveAttendance() {
            const studentId = byId('classroom-attendance-student').value;
            if (!studentId) return setMessage('Select a student first.', 'error');
            try {
                const response = await staffApi(`/api/attendance/${encodeURIComponent(studentId)}`, {
                    method: 'PUT',
                    body: JSON.stringify({
                        date: byId('classroom-attendance-date').value,
                        status: byId('classroom-attendance-status').value,
                        note: byId('classroom-attendance-note').value.trim()
                    })
                });
                byId('classroom-attendance-note').value = '';
                await loadAttendance();
                setMessage(`Attendance saved.${notificationSummary(response.notifications)}`, response.notifications?.failed ? 'error' : 'success');
            } catch (error) {
                setMessage(error.message, 'error');
            }
        }

        async function createAnnouncement() {
            const sponsorId = state.isSuperAdmin ? byId('classroom-announcement-sponsor').value : state.user?.uid;
            if (!sponsorId) return setMessage('Select an instructor first.', 'error');
            try {
                const response = await staffApi('/api/announcements', {
                    method: 'POST',
                    body: JSON.stringify({
                        sponsorId,
                        className: byId('classroom-announcement-class').value.trim(),
                        title: byId('classroom-announcement-title').value.trim(),
                        body: byId('classroom-announcement-body').value.trim()
                    })
                });
                byId('classroom-announcement-title').value = '';
                byId('classroom-announcement-body').value = '';
                setMessage(`Announcement published.${notificationSummary(response.notifications)}`, response.notifications?.failed ? 'error' : 'success');
                await loadAnnouncements();
            } catch (error) {
                setMessage(error.message, 'error');
            }
        }

        async function deleteAnnouncement(event) {
            const button = event.target.closest('[data-delete-announcement]');
            if (!button) return;
            const id = button.dataset.deleteAnnouncement;
            if (!window.confirm('Delete this announcement?')) return;
            try {
                await staffApi(`/api/announcements/${encodeURIComponent(id)}`, { method: 'DELETE' });
                setMessage('Announcement deleted.', 'success');
                await loadAnnouncements();
            } catch (error) {
                setMessage(error.message, 'error');
            }
        }

        function openModal() {
            ensureModal();
            modal.classList.remove('hidden');
            loadStaffData();
        }

        function addLaunchButton() {
            if (byId('classroom-launch-btn')) return;
            const button = document.createElement('button');
            button.type = 'button';
            button.id = 'classroom-launch-btn';
            button.innerHTML = '<i class="fa-solid fa-chalkboard-user w-5 text-center"></i> <span class="font-medium">Classroom &amp; Notifications</span>';
            button.addEventListener('click', openModal);
            if (adminPage) {
                button.className = 'w-full flex items-center gap-3 px-4 py-3 hover:bg-gray-800 hover:text-white rounded-lg transition-colors text-left';
                const nav = document.querySelector('#admin-dashboard-section nav');
                if (nav) nav.appendChild(button);
            } else {
                button.className = 'border border-gray-300 rounded px-3 py-2 text-sm bg-white text-gray-700 hover:bg-gray-100 cursor-pointer whitespace-nowrap';
                const controls = byId('dashboard-controls');
                if (controls) controls.appendChild(button);
            }
        }

        onReady(addLaunchButton);
    }

    initializeStaffInterface();
})();
