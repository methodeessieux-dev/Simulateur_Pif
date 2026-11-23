const assert = require('assert');
const { WorkshopAnimator } = require('../js/animation.js');

// Minimal DOM mock for WorkshopAnimator
function createMockElement(tag) {
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    style: {},
    children: [],
    _innerHTML: '',
    listeners: {},
    set innerHTML(val) {
      this._innerHTML = val;
      if (val === '') this.children = [];
    },
    get innerHTML() {
      return this._innerHTML;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(evt, cb) {
      this.listeners[evt] = cb;
    },
    querySelector(sel) {
      if (sel === '#anim-progress-fill') {
        if (!this._fill) this._fill = createMockElement('div');
        return this._fill;
      }
      if (sel === '#anim-time-current') {
        if (!this._cur) this._cur = createMockElement('span');
        return this._cur;
      }
      if (sel === '.anim-progress-track') {
        if (!this._track) this._track = createMockElement('div');
        return this._track;
      }
      return null;
    }
  };
  return el;
}

const container = createMockElement('div');
global.document = {
  getElementById: (id) => (id === 'anim-test' ? container : null),
  createElement: (tag) => createMockElement(tag),
};

let rafQueue = [];
let nextRafId = 1;
global.requestAnimationFrame = (cb) => {
  const id = nextRafId++;
  rafQueue.push({ id, cb });
  return id;
};
global.cancelAnimationFrame = (id) => {
  rafQueue = rafQueue.filter(item => item.id !== id);
};

// Test 1: init starts at first task start (e.g. 360 = 06:00), no NaN on play()
const anim = new WorkshopAnimator('anim-test');
const postes = [
  { id: 'p1', nom: 'Poste 1', emplacements: 1 },
  { id: 'p2', nom: 'Poste 2', emplacements: 1 },
  { id: 'p3', nom: 'Poste 3', emplacements: 1 }
];
const essieux = [
  { id: 'e1', nom: 'E1', arrivalTime: 0 },
  { id: 'e2', nom: 'E2', arrivalTime: 0 }
];
const tasks = [
  { essieuxId: 'e1', essieuxNom: 'E1', consistanceCouleur: '#3b82f6', posteId: 'p1', slotIdx: 0, operationNom: 'Op1', start: 360, end: 420, departure: 420, duree: 60, blocage: 0, openStart: 360, openEnd: 1020 },
  { essieuxId: 'e1', essieuxNom: 'E1', consistanceCouleur: '#3b82f6', posteId: 'p2', slotIdx: 0, operationNom: 'Op2', start: 450, end: 510, departure: 510, duree: 60, blocage: 0, openStart: 360, openEnd: 1020 },
  { essieuxId: 'e1', essieuxNom: 'E1', consistanceCouleur: '#3b82f6', posteId: 'p3', slotIdx: 0, operationNom: 'Op3', start: 520, end: 580, departure: 580, duree: 60, blocage: 0, openStart: 360, openEnd: 1020 },
  { essieuxId: 'e2', essieuxNom: 'E2', consistanceCouleur: '#f59e0b', posteId: 'p1', slotIdx: 0, operationNom: 'Op1', start: 420, end: 480, departure: 480, duree: 60, blocage: 0, openStart: 360, openEnd: 1020 }
];

anim.init(tasks, essieux, postes, 580);
assert.strictEqual(anim.currentTime, 360, 'Should initialize at earliest task start');
assert.ok(anim._slotEls.get('p1:0').innerHTML.includes('E1'), 'E1 must be active on P1 at t=360');
assert.ok(anim._queueEls.get('p1').innerHTML.includes('E2'), 'E2 waiting for P1 must be in P1 queue at t=360');
assert.strictEqual(anim._queueEls.get('p2').innerHTML, '', 'P2 queue must be empty while E1 is on P1');
assert.strictEqual(anim._queueEls.get('p3').innerHTML, '', 'P3 queue must be empty while E1 is on P1');

// Test 2: play() advances time cleanly without NaN
anim.setSpeed(10);
anim.play();
assert.ok(Number.isFinite(anim.currentTime), 'currentTime must stay finite after play()');
assert.strictEqual(rafQueue.length, 1, 'play() must schedule requestAnimationFrame');

// Simulate 2 RAF ticks (t=1000ms then t=7000ms => +6s * 10 = +60 min => t=420)
rafQueue.shift().cb(1000);
assert.strictEqual(anim.currentTime, 360);
rafQueue.shift().cb(7000);
assert.strictEqual(anim.currentTime, 420, 'Time should advance by 60 min after 6s at x10');
assert.ok(anim._slotEls.get('p1:0').innerHTML.includes('E2'), 'E2 should now be on P1');
assert.ok(anim._queueEls.get('p2').innerHTML.includes('E1'), 'E1 waiting for P2 should appear in P2 queue');
assert.strictEqual(anim._queueEls.get('p3').innerHTML, '', 'E1 must NOT appear in P3 queue yet');

// Test 3: Overnight progress stays accurate during closed hours
const overnightTasks = [
  {
    essieuxId: 'e1', essieuxNom: 'E1', consistanceCouleur: '#3b82f6',
    posteId: 'p1', slotIdx: 0, operationNom: 'LongOp',
    start: 960, end: 1920, departure: 1920, duree: 120, blocage: 0,
    openStart: 420, openEnd: 1020 // 07:00 - 17:00 (60 min done Day 1: 960..1020, 60 min Day 2: 1860..1920)
  }
];
anim.init(overnightTasks, [{ id: 'e1', nom: 'E1', arrivalTime: 0 }], [postes[0]], 1920);
anim.seek(1200); // 20:00 (closed overnight)
assert.ok(anim._slotEls.get('p1:0').innerHTML.includes('width:50%'), 'Overnight progress should stay at 50%, not 100%');

// Test 4: reset() returns to minStart and stops RAF
anim.play();
anim.reset();
assert.strictEqual(anim.isPlaying, false);
assert.strictEqual(anim.currentTime, 960);

// Test 5: Shared resource workSegments -> waiting for operator & active operator badge
const sharedResTasks = [
  {
    essieuxId: 'e1', essieuxNom: 'E1', consistanceCouleur: '#3b82f6',
    posteId: 'p1', slotIdx: 0, operationNom: 'OpShared',
    start: 0, end: 50, departure: 50, duree: 20, blocage: 0,
    workSegments: [[0, 10], [40, 50]],
    ressourcePartagee: 'Op1'
  }
];
anim.init(sharedResTasks, [{ id: 'e1', nom: 'E1', arrivalTime: 0 }], [postes[0]], 50);
anim.seek(20);
const slotHtml20 = anim._slotEls.get('p1:0').innerHTML;
assert.ok(slotHtml20.includes('Attente opérateur'), 'Should show Attente opérateur between segments at t=20');
assert.ok(slotHtml20.includes('width:50%'), 'Progress should be 50% (10/20) at t=20');
if (anim._operatorEls && anim._operatorEls.get('p1')) {
  assert.ok(!anim._operatorEls.get('p1').textContent.includes('Op1'), 'Operator Op1 should not be active at t=20');
}

anim.seek(45);
assert.ok(anim._operatorEls && anim._operatorEls.get('p1'), 'Operator badge element must exist on poste');
assert.ok(anim._operatorEls.get('p1').textContent.includes('Op1'), 'Operator Op1 must be displayed active at t=45');
assert.ok(!anim._slotEls.get('p1:0').innerHTML.includes('Attente opérateur'), 'Should not show Attente opérateur inside segment at t=45');
assert.strictEqual(container.children[0].children[0].children[0].textContent, 'Poste 1', 'Poste header text must remain preserved');

console.log('WorkshopAnimator tests PASSED !');

