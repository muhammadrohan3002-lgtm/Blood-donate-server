require('dotenv').config();
const { connectDB, closeDB, getCollection } = require('../src/config/db');

async function promoteUserToAdmin() {
  const targetEmail = (process.argv[2] || '').trim().toLowerCase();
  if (!targetEmail) {
    console.error('Usage: npm run make-admin -- <registered-user-email>');
    process.exit(1);
  }

  await connectDB();
  const users = getCollection('users');
  const existing = await users.findOne({ email: targetEmail });
  if (!existing) {
    console.error(`No user found with email: ${targetEmail}. Register the account first.`);
    await closeDB();
    process.exit(1);
  }

  await users.updateOne(
    { _id: existing._id },
    { $set: { role: 'admin', status: 'active', updatedAt: new Date() } }
  );
  console.log(`Promoted ${targetEmail} to role="admin" (status="active").`);
  await closeDB();
}

promoteUserToAdmin().catch(async (err) => {
  console.error('Failed to promote admin:', err.message);
  await closeDB().catch(() => {});
  process.exit(1);
});
