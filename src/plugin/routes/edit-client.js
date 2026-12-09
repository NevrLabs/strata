// Strata editor client (§6). Served as a same-origin external script by
// `edit-client.ts`, so the §8 CSP needs no hash for it and the editor still
// works when Starlight's inline hashes change.
(function () {
  var root = document.querySelector('[data-strata-editor]');
  if (!root) return;

  var body = root.querySelector('textarea[name="body_md"]');
  var preview = root.querySelector('[data-preview]');
  var note = root.querySelector('[data-note]');
  var conflict = root.querySelector('[data-conflict]');
  var path = root.getAttribute('data-path') || '/';
  var head = root.getAttribute('data-head');
  var published = root.getAttribute('data-published');
  var oldLevel = Number(root.getAttribute('data-level') || 1);
  var writeUrl = '/_strata/edit/write' + (path === '/' ? '/' : path);

  function field(name) {
    return root.querySelector('[name="' + name + '"]');
  }

  function post(url, payload) {
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    }).then(function (response) {
      return response
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          return { response: response, data: data };
        });
    });
  }

  if (body && preview && note) {
    var timer = 0;
    body.addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        post('/_strata/edit/preview', { path: path, body_md: body.value }).then(function (result) {
          if (result.response.ok) preview.innerHTML = result.data.html;
          else note.textContent = result.data.error || 'preview failed';
        });
      }, 250);
    });
  }

  function attempt(action) {
    if (!body || !note) return;
    var level = Number(field('level').value);
    if (action === 'save' && level < oldLevel && level === 1 && !confirm('Make this page public (level 1)?')) return;
    if (action === 'archive' && !confirm('Archive this page? Every reader loses it.')) return;

    note.textContent = 'Saving…';
    if (conflict) conflict.hidden = true;

    post(writeUrl, {
      action: action,
      title: field('title').value,
      level: level,
      order: Number(field('order').value),
      description: field('description').value,
      body_md: body.value,
      base_revision_id: head ? Number(head) : null,
      base_published_revision_id: published ? Number(published) : null,
      revision_id: head ? Number(head) : null,
    }).then(function (result) {
      if (result.response.ok) {
        window.location.reload();
        return;
      }
      note.textContent = result.data.error || 'that did not work';
      if (result.response.status === 409 && result.data.diff && conflict) {
        conflict.hidden = false;
        conflict.textContent = result.data.diff
          .map(function (line) {
            var marker = line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  ';
            return marker + line.text;
          })
          .join('\n');
      }
    });
  }

  var buttons = root.querySelectorAll('[data-action]');
  for (var index = 0; index < buttons.length; index += 1) {
    buttons[index].addEventListener('click', function () {
      attempt(this.getAttribute('data-action'));
    });
  }
})();
