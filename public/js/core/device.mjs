export const device = {
  get isSecure() {
    return typeof window !== 'undefined' && window.isSecureContext === true;
  },
  get hasContactPicker() {
    return typeof navigator !== 'undefined'
      && typeof navigator.contacts?.select === 'function';
  },
};
