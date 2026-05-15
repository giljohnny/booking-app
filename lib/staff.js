// lib/staff.js — Staff loaded from environment variables
function getStaffList() {
  var staff = [];
  for (var i = 1; i <= 10; i++) {
    var key  = process.env['STAFF_KEY_' + i];
    var name = process.env['STAFF_NAME_' + i];
    if (key) {
      staff.push({ id: 'staff' + i, key: key, name: name || ('Staff ' + i) });
    }
  }
  return staff;
}

function getStaffByKey(key) {
  return getStaffList().find(function(s) { return s.key === key; }) || null;
}

function getStaffById(id) {
  return getStaffList().find(function(s) { return s.id === id; }) || null;
}

module.exports = { getStaffList, getStaffByKey, getStaffById };
