const $ = (id) => document.getElementById(id);
const features = {};
// The same loading shape as Bone in components/ui.jsx, for the parts a module fills by itself. It is written once: writing
// it again on every tick would start its light over.
const bone = (w, kind = '') => `<i class="bone ${kind}" style="width:${w}" aria-hidden="true"></i>`;
const showLoading = (el, html) => {
  if (!el.querySelector('.bone')) el.innerHTML = html;
};

export { features, $, bone, showLoading };
