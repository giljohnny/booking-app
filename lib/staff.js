// lib/staff.js — Staff loaded from environment variables
function getStaffList() {
  const list = [];
  for (let i = 1; i <= 10; i++) {
    const key  = process.env['STAFF_KEY_' + i];
    const name = process.env['STAFF_NAME_' + i];
    if (key) list.push({ id: 'staff' + i, key: key, name: name || ('Staff ' + i) });
  }
  return list;
}

function getStaffByKey(key) { return getStaffList().find(s => s.key === key) || null; }
function getStaffById(id)   { return getStaffList().find(s => s.id === id)   || null; }

module.exports = { getStaffList, getStaffByKey, getStaffById };
