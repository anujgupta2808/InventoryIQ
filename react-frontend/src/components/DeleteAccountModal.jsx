import React, { useState } from 'react';
import { useInventory } from '../context/InventoryContext';

export const DeleteAccountModal = ({ isOpen, onClose }) => {
  const { user, deleteAccount, exportBackup } = useInventory();
  const [confirmText, setConfirmText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  if (!isOpen || !user) return null;

  const isOwner = String(user.role || '').toLowerCase() === 'owner';

  const handleClose = () => {
    if (isDeleting) return;
    setConfirmText('');
    setErrorMsg('');
    onClose();
  };

  const handleDelete = async (e) => {
    e.preventDefault();
    if (confirmText.trim() !== 'DELETE') {
      setErrorMsg('Please type DELETE in all caps to confirm.');
      return;
    }

    setErrorMsg('');
    setIsDeleting(true);
    try {
      const res = await deleteAccount({ confirmationText: confirmText.trim() });
      if (!res?.success) {
        setErrorMsg(res?.message || 'Unable to delete account.');
      } else {
        setConfirmText('');
        onClose();
      }
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div
      className="iq-modal-backdrop"
      style={{ zIndex: 1080, opacity: 1 }}
      onClick={handleClose}
    >
      <div
        className="iq-modal-container p-0"
        style={{ maxWidth: 480, opacity: 1, backgroundColor: '#1A1A1A', border: '1px solid rgba(239, 68, 68, 0.45)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="d-flex align-items-center justify-content-between p-3 border-bottom border-danger border-opacity-25">
          <div className="d-flex align-items-center gap-2">
            <i className="bi bi-exclamation-octagon-fill text-danger fs-5"></i>
            <h5 className="modal-title fw-bold text-white mb-0">Delete Account Permanently</h5>
          </div>
          <button
            type="button"
            className="btn-close btn-close-white"
            onClick={handleClose}
            disabled={isDeleting}
          ></button>
        </div>

        <form onSubmit={handleDelete} style={{ opacity: 1 }}>
          <div className="p-4">
            <div className="p-3 rounded border border-danger border-opacity-50 mb-3" style={{ background: 'rgba(239, 68, 68, 0.1)' }}>
              <div className="text-danger fw-semibold small mb-1">
                This action is permanent and cannot be undone.
              </div>
              <p className="text-secondary small mb-0">
                {isOwner ? (
                  <>
                    Deleting your Owner account (<strong className="text-white">{user.email}</strong>) will permanently remove your login profile, sessions, organization records in Supabase, and all local business data (products, sales, purchases, customers, suppliers, and logs) from this device.
                  </>
                ) : (
                  <>
                    Deleting your account (<strong className="text-white">{user.email}</strong>) will permanently remove your profile, authentication access, active sessions, and team membership from the database.
                  </>
                )}
              </p>
            </div>

            {isOwner && (
              <div className="d-flex align-items-center justify-content-between p-2 rounded bg-secondary-dark border border-secondary mb-3">
                <span className="text-secondary small">Want to keep a copy of your shop records first?</span>
                <button
                  type="button"
                  className="btn btn-outline-warning btn-sm py-1 px-2"
                  onClick={exportBackup}
                  disabled={isDeleting}
                >
                  <i className="bi bi-download me-1"></i>Export Backup
                </button>
              </div>
            )}

            {errorMsg && (
              <div className="p-2 mb-3 rounded border border-danger border-opacity-50 text-danger small">
                {errorMsg}
              </div>
            )}

            <div className="mb-1">
              <label htmlFor="deleteAccountConfirmInput" className="form-label text-secondary small">
                Type <strong className="text-danger">DELETE</strong> to confirm permanent removal:
              </label>
              <input
                id="deleteAccountConfirmInput"
                type="text"
                autoComplete="off"
                className="form-control form-control-iq border-danger"
                placeholder="Type DELETE"
                value={confirmText}
                onChange={(e) => {
                  setConfirmText(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                disabled={isDeleting}
              />
            </div>
          </div>

          <div className="border-top border-secondary p-3 d-flex justify-content-end gap-2">
            <button
              type="button"
              className="btn btn-secondary-custom btn-sm"
              onClick={handleClose}
              disabled={isDeleting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-danger btn-sm fw-semibold"
              disabled={isDeleting || confirmText.trim() !== 'DELETE'}
            >
              {isDeleting ? 'Deleting Account...' : 'Permanently Delete Account'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
