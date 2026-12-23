const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ObjectId } = require('mongodb');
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
          Origin: 'http://localhost:5174',
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      return { status: res.status, data, headers: res.headers };
    }

    // 1. Health check & providers metadata
    const health = await api('/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.auth, 'better-auth');

    const providers = await api('/auth/providers');
    assert.equal(providers.status, 200);
    assert.equal(providers.data.authProvider, 'better-auth');
    assert.equal(providers.data.emailPasswordEnabled, true);
    if (providers.data.googleEnabled) {
      const badGoogleToken = await api('/api/auth/one-tap/callback', {
        method: 'POST',
        body: { idToken: 'invalid.jwt.token' },
      });
      assert.equal(badGoogleToken.status, 400);
    }

    // 2. Better Auth email/password signup & login
    const ts = Date.now();
    const requesterEmail = `req_${ts}@redpulse.test`;
    const helperEmail = `donor_${ts}@redpulse.test`;
    const adminEmail = `admin_${ts}@redpulse.test`;
    createdEmails.push(requesterEmail, helperEmail, adminEmail);

    // Missing blood group should fail validation cleanly
    const badSignup = await api('/api/auth/sign-up/email', {
      method: 'POST',
      body: {
        name: 'Missing Group',
        email: `bad_${ts}@redpulse.test`,
        password: 'Password123',
        district: 'Dhaka',
        upazila: 'Mirpur',
      },
    });
    assert.equal(badSignup.status, 400);

    for (const u of [
      { name: 'Requester User', email: requesterEmail, bloodGroup: 'O+', district: 'Dhaka', upazila: 'Dhanmondi' },
      { name: 'Volunteer Helper', email: helperEmail, bloodGroup: 'A+', district: 'Cumilla', upazila: 'Debidwar' },
      { name: 'Admin Account', email: adminEmail, bloodGroup: 'B+', district: 'Dhaka', upazila: 'Mirpur' },
    ]) {
      const reg = await api('/api/auth/sign-up/email', {
        method: 'POST',
        body: {
          ...u,
          image: 'https://i.ibb.co/test-avatar.jpg',
          password: 'Password123',
        },
      });
      assert.equal(reg.status, 200);
      assert.equal(reg.data.token, null); // autoSignIn is disabled on email signup
      assert.equal(reg.data.user.role, 'donor');
      assert.equal(reg.data.user.status, 'active');
    }

    // Promote adminEmail in DB like "Edit from database"
    await getCollection('users').updateOne({ email: adminEmail }, { $set: { role: 'admin' } });

    const reqLogin = await api('/api/auth/sign-in/email', {
      method: 'POST',
      body: { email: requesterEmail, password: 'Password123' },
    });
    assert.equal(reqLogin.status, 200);
    const requesterToken = reqLogin.headers.get('set-auth-token') || reqLogin.data.token;
    assert.ok(requesterToken);

    const helperLogin = await api('/api/auth/sign-in/email', {
      method: 'POST',
      body: { email: helperEmail, password: 'Password123' },
    });
    const helperToken = helperLogin.headers.get('set-auth-token') || helperLogin.data.token;
    assert.ok(helperToken);

    const adminLogin = await api('/api/auth/sign-in/email', {
      method: 'POST',
      body: { email: adminEmail, password: 'Password123' },
    });
    const adminToken = adminLogin.headers.get('set-auth-token') || adminLogin.data.token;
    assert.equal(adminLogin.data.user.role, 'admin');

    // Verify Better Auth session endpoint & custom /auth/me hydration
    const betterSession = await api('/api/auth/get-session', { token: requesterToken });
    assert.equal(betterSession.status, 200);
    assert.equal(betterSession.data.user.email, requesterEmail);

    const me = await api('/auth/me', { token: requesterToken });
    assert.equal(me.status, 200);
    assert.equal(me.data.email, requesterEmail);

    // 3. Profile update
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
    const blockRes = await api(`/users/${reqLogin.data.user.id}/status`, {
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
    const unblockRes = await api(`/users/${reqLogin.data.user.id}/status`, {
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
    const makeVol = await api(`/users/${helperLogin.data.user.id}/role`, {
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

    // 9. OAuth bridge & Better Auth One-Time Token (OTT) exchange
    const bridgeRes = await fetch(
      `${baseUrl}/auth/oauth-success?clientOrigin=${encodeURIComponent('http://localhost:5174')}&next=${encodeURIComponent('/dashboard/profile')}`,
      {
        headers: { Authorization: `Bearer ${requesterToken}` },
        redirect: 'manual',
      }
    );
    assert.equal(bridgeRes.status, 302);
    const bridgeLoc = new URL(bridgeRes.headers.get('location'));
    assert.equal(bridgeLoc.pathname, '/oauth-callback');
    assert.equal(bridgeLoc.searchParams.get('next'), '/dashboard/profile');
    const ott = bridgeLoc.searchParams.get('ott');
    assert.ok(ott);

    const ottVerify = await api('/api/auth/one-time-token/verify', {
      method: 'POST',
      body: { token: ott },
    });
    assert.equal(ottVerify.status, 200);
    const ottBearerToken = ottVerify.headers.get('set-auth-token');
    assert.ok(ottBearerToken);

    const ottMe = await api('/auth/me', { token: ottBearerToken });
    assert.equal(ottMe.status, 200);
    assert.equal(ottMe.data.email, requesterEmail);

    // 10. Sign-out revokes session cleanly
    const signOutRes = await api('/api/auth/sign-out', {
      method: 'POST',
      token: requesterToken,
      body: {},
    });
    assert.equal(signOutRes.status, 200);

    const revokedMe = await api('/auth/me', { token: requesterToken });
    assert.equal(revokedMe.status, 401);

    // 11. Vercel production filesystem guard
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

    console.log('All RedPulse Blood Donation Better Auth integration tests passed!');
  } finally {
    try {
      const usersCol = getCollection('users');
      const accountsCol = getCollection('account');
      const sessionsCol = getCollection('session');
      for (const email of createdEmails) {
        const userDoc = await usersCol.findOne({ email }).catch(() => null);
        if (userDoc?._id) {
          const idCandidates = [userDoc._id, String(userDoc._id)];
          if (ObjectId.isValid(String(userDoc._id))) {
            idCandidates.push(new ObjectId(String(userDoc._id)));
          }
          await accountsCol.deleteMany({ userId: { $in: idCandidates } }).catch(() => {});
          await sessionsCol.deleteMany({ userId: { $in: idCandidates } }).catch(() => {});
          await usersCol.deleteOne({ _id: userDoc._id }).catch(() => {});
        }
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
