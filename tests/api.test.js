const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { app, ensureReady } = require('../src/app');
const { closeDB, getCollection, parseDbId } = require('../src/config/db');

async function runTests() {
  let server;
  const createdEmails = [];
  const createdRequestIds = [];
  const createdContactEmails = [];

  try {
    await ensureReady();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    async function api(route, options = {}) {
      const res = await fetch(`${baseUrl}${route}`, {
        method: options.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
      const data = await res.json();
      return { status: res.status, data };
    }

    // 1. Health check
    const health = await api('/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    // 2. Donor & second-donor registration + login (JWT + bcryptjs)
    const ts = Date.now();
    const requesterEmail = `req_${ts}@redpulse.test`;
    const helperEmail = `donor_${ts}@redpulse.test`;
    const adminEmail = `admin_${ts}@redpulse.test`;
    createdEmails.push(requesterEmail, helperEmail, adminEmail);

    for (const u of [
      { name: 'Requester User', email: requesterEmail, bloodGroup: 'O+', district: 'Dhaka', upazila: 'Dhanmondi' },
      { name: 'Volunteer Helper', email: helperEmail, bloodGroup: 'A+', district: 'Cumilla', upazila: 'Debidwar' },
      { name: 'Admin Account', email: adminEmail, bloodGroup: 'B+', district: 'Dhaka', upazila: 'Mirpur' },
    ]) {
      const reg = await api('/auth/register', {
        method: 'POST',
        body: {
          ...u,
          avatar: 'https://i.ibb.co/test-avatar.jpg',
          password: 'Password123',
          confirm_password: 'Password123',
        },
      });
      assert.equal(reg.status, 201);
      assert.equal(reg.data.user.role, 'donor');
      assert.equal(reg.data.user.status, 'active');
      assert.equal(reg.data.user.passwordHash, undefined);
    }

    // Promote adminEmail in DB like "Edit from database"
    await getCollection('users').updateOne({ email: adminEmail }, { $set: { role: 'admin' } });

    const reqLogin = await api('/auth/login', {
      method: 'POST',
      body: { email: requesterEmail, password: 'Password123' },
    });
    assert.equal(reqLogin.status, 200);
    const requesterToken = reqLogin.data.token;

    const helperLogin = await api('/auth/login', {
      method: 'POST',
      body: { email: helperEmail, password: 'Password123' },
    });
    const helperToken = helperLogin.data.token;

    const adminLogin = await api('/auth/login', {
      method: 'POST',
      body: { email: adminEmail, password: 'Password123' },
    });
    assert.equal(adminLogin.data.user.role, 'admin');
    const adminToken = adminLogin.data.token;

    // 3. Profile fetch & update
    const me = await api('/auth/me', { token: requesterToken });
    assert.equal(me.status, 200);
    assert.equal(me.data.email, requesterEmail);

    const updatedProfile = await api('/auth/profile', {
      method: 'PATCH',
      token: requesterToken,
      body: { name: 'Requester Updated', bloodGroup: 'AB+' },
    });
    assert.equal(updatedProfile.status, 200);
    assert.equal(updatedProfile.data.user.name, 'Requester Updated');
    assert.equal(updatedProfile.data.user.bloodGroup, 'AB+');

    // 4. Search active donors by blood group, district, upazila
    const searchRes = await api('/donors/search?bloodGroup=A%2B&district=Cumilla&upazila=Debidwar');
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.data.donors.some((d) => d.email === helperEmail));

    // 5. Create donation request + blocked user check
    const createReq = await api('/donation-requests', {
      method: 'POST',
      token: requesterToken,
      body: {
        recipientName: 'Rahim Uddin',
        recipientDistrict: 'Dhaka',
        recipientUpazila: 'Dhanmondi',
        hospitalName: 'Dhaka Medical College Hospital',
        fullAddress: 'Zahir Raihan Rd, Dhaka',
        bloodGroup: 'A+',
        donationDate: '2026-12-30',
        donationTime: '10:30 AM',
        requestMessage: 'Urgent surgery blood needed.',
      },
    });
    assert.equal(createReq.status, 201);
    const requestId = createReq.data.request._id;
    createdRequestIds.push(requestId);
    assert.equal(createReq.data.request.donationStatus, 'pending');
    assert.equal(createReq.data.request.requesterEmail, requesterEmail);

    // Block requester via Admin API and verify creation is blocked (403)
    const blockRes = await api(`/users/${reqLogin.data.user._id}/status`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'blocked' },
    });
    assert.equal(blockRes.status, 200);
    assert.equal(blockRes.data.user.status, 'blocked');

    const blockedCreate = await api('/donation-requests', {
      method: 'POST',
      token: requesterToken,
      body: {
        recipientName: 'Should Fail',
        recipientDistrict: 'Dhaka',
        recipientUpazila: 'Mirpur',
        hospitalName: 'DMCH',
        fullAddress: 'Dhaka',
        bloodGroup: 'O+',
        donationDate: '2026-12-30',
        donationTime: '12:00 PM',
        requestMessage: 'Blocked check',
      },
    });
    assert.equal(blockedCreate.status, 403);

    // Unblock requester
    const unblockRes = await api(`/users/${reqLogin.data.user._id}/status`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'active' },
    });
    assert.equal(unblockRes.status, 200);

    // 6. Public pending list & private details + Donate transition (pending -> inprogress)
    const pendingList = await api('/donation-requests/pending?page=1&limit=20');
    assert.equal(pendingList.status, 200);
    assert.ok(pendingList.data.requests.some((r) => r._id === requestId));

    const unauthDetails = await api(`/donation-requests/${requestId}`);
    assert.equal(unauthDetails.status, 401);

    const detailsRes = await api(`/donation-requests/${requestId}`, { token: helperToken });
    assert.equal(detailsRes.status, 200);
    assert.equal(detailsRes.data.hospitalName, 'Dhaka Medical College Hospital');

    const donateRes = await api(`/donation-requests/${requestId}/donate`, {
      method: 'PATCH',
      token: helperToken,
    });
    assert.equal(donateRes.status, 200);
    assert.equal(donateRes.data.request.donationStatus, 'inprogress');
    assert.equal(donateRes.data.request.donorEmail, helperEmail);

    // Requester transitions inprogress -> done
    const doneRes = await api(`/donation-requests/${requestId}/status`, {
      method: 'PATCH',
      token: requesterToken,
      body: { status: 'done' },
    });
    assert.equal(doneRes.status, 200);
    assert.equal(doneRes.data.request.donationStatus, 'done');

    // 7. Admin promotes helper to Volunteer -> Volunteer can update status but cannot edit/delete/manage users
    const makeVol = await api(`/users/${helperLogin.data.user._id}/role`, {
      method: 'PATCH',
      token: adminToken,
      body: { role: 'volunteer' },
    });
    assert.equal(makeVol.status, 200);
    assert.equal(makeVol.data.user.role, 'volunteer');

    const volAllReq = await api('/donation-requests?status=done', { token: helperToken });
    assert.equal(volAllReq.status, 200);
    assert.ok(volAllReq.data.requests.some((r) => r._id === requestId));

    const volForbiddenUsers = await api('/users', { token: helperToken });
    assert.equal(volForbiddenUsers.status, 403);

    const volForbiddenDelete = await api(`/donation-requests/${requestId}`, {
      method: 'DELETE',
      token: helperToken,
    });
    assert.equal(volForbiddenDelete.status, 403);

    const volStatusUpdate = await api(`/donation-requests/${requestId}/status`, {
      method: 'PATCH',
      token: helperToken,
      body: { status: 'canceled' },
    });
    assert.equal(volStatusUpdate.status, 200);
    assert.equal(volStatusUpdate.data.request.donationStatus, 'canceled');

    // 8. Public Homepage Stats + Admin Stats Overview + Charts + Funding list + Contact Us
    const publicStats = await api('/stats/public');
    assert.equal(publicStats.status, 200);
    assert.equal(typeof publicStats.data.activeDonors, 'number');
    assert.equal(typeof publicStats.data.totalFunding, 'number');
    assert.equal(typeof publicStats.data.totalRequests, 'number');
    assert.ok(publicStats.data.totalRequests >= 1);

    const overview = await api('/stats/overview', { token: adminToken });
    assert.equal(overview.status, 200);
    assert.ok(overview.data.totalUsers >= 3);
    assert.ok(Array.isArray(overview.data.charts.daily));
    assert.ok(Array.isArray(overview.data.charts.weekly));
    assert.ok(Array.isArray(overview.data.charts.monthly));

    const fundsList = await api('/funds', { token: requesterToken });
    assert.equal(fundsList.status, 200);

    const badCheckoutAmount = await api('/funds/create-checkout-session', {
      method: 'POST',
      token: requesterToken,
      body: { amount: 0 },
    });
    assert.equal(badCheckoutAmount.status, 400);

    const contactEmail = `contact_${ts}@redpulse.test`;
    createdContactEmails.push(contactEmail);
    const contactRes = await api('/contacts', {
      method: 'POST',
      body: { name: 'Visitor', email: contactEmail, message: 'Looking to organize a camp.' },
    });
    assert.equal(contactRes.status, 201);

    // Owner deletes request cleanly
    const delReq = await api(`/donation-requests/${requestId}`, {
      method: 'DELETE',
      token: requesterToken,
    });
    assert.equal(delReq.status, 200);

    // 9. Vercel production filesystem guard
    const prodGuard = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      fs.mkdirSync = () => { throw new Error('fs.mkdirSync forbidden in production'); };
      const { connectDB } = require('./src/config/db');
      (async () => {
        await assert.rejects(connectDB(), /MONGODB_URI is required/i);
      })().catch((e) => { console.error(e); process.exit(1); });
    `;
    execFileSync(process.execPath, ['-e', prodGuard], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, NODE_ENV: 'production', VERCEL: '1', MONGODB_URI: '' },
      stdio: 'pipe',
    });

    console.log('All RedPulse Blood Donation server integration tests passed!');
  } finally {
    try {
      for (const email of createdEmails) {
        await getCollection('users').deleteOne({ email }).catch(() => {});
      }
      for (const rid of createdRequestIds) {
        await getCollection('donationRequests').deleteOne({ _id: parseDbId(rid) }).catch(() => {});
      }
      for (const cEmail of createdContactEmails) {
        await getCollection('contacts').deleteOne({ email: cEmail }).catch(() => {});
      }
    } catch {
      // Ignore cleanup if DB never initialized
    }
    if (server) server.close();
    await closeDB().catch(() => {});
  }
}

runTests().catch((err) => {
  console.error('Test failure:', err);
  process.exit(1);
});
