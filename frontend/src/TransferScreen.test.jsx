import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TransferScreen from './TransferScreen';
import { formatKoboToNaira, parseNairaToKobo } from './money';
import { savePendingTransfer } from './pendingTransfer';
import { TimeoutError } from './api';

const ALICE = {
  id: 'user-alice',
  email: 'alice@example.test',
  full_name: 'Alice Adebayo',
  wallet_number: '1000000001',
  balance: 5000000,
  currency: 'NGN',
};

beforeEach(() => {
  sessionStorage.clear();
});

describe('FE-02: Naira parsing and formatting without floating-point arithmetic', () => {
  it('parses valid inputs into exact kobo and rejects invalid inputs', () => {
    expect(parseNairaToKobo('1500.5')).toEqual({ valid: true, kobo: 150050 });
    expect(parseNairaToKobo('1,500.50')).toEqual({ valid: true, kobo: 150050 });
    expect(parseNairaToKobo('0.1')).toEqual({ valid: true, kobo: 10 });
    expect(parseNairaToKobo('19.99')).toEqual({ valid: true, kobo: 1999 });
    expect(parseNairaToKobo('abc').valid).toBe(false);
    expect(parseNairaToKobo('1.234').valid).toBe(false);
    expect(formatKoboToNaira(150050)).toBe('₦1,500.50');
    expect(formatKoboToNaira(500000)).toBe('₦5,000.00');
  });
});

describe('Stage 5 TransferScreen UI tests (FE-01, FE-03..FE-08)', () => {
  it('FE-01: confirmation shows recipient, amount, and total debit; cancelling sends nothing', async () => {
    const user = userEvent.setup();
    const submitTransfer = vi.fn().mockResolvedValue({
      status: 200,
      body: {
        data: {
          transaction_id: 'tx-1',
          reference: 'OS-20261229-ABC123',
          status: 'SUCCESSFUL',
          amount: 500000,
          total_debit: 500000,
        },
        error: null,
      },
    });

    render(
      <TransferScreen
        token="tok"
        user={ALICE}
        api={{ submitTransfer, fetchStatusByKey: vi.fn(), fetchMe: vi.fn() }}
      />
    );

    await user.type(screen.getByLabelText(/Amount/i), '5000');
    await user.click(screen.getByRole('button', { name: /Review Transfer/i }));

    expect(screen.getByRole('heading', { name: 'Confirm Transfer' })).toBeInTheDocument();
    expect(screen.getByTestId('confirm-total-debit')).toHaveTextContent('₦5,000.00');
    expect(submitTransfer).not.toHaveBeenCalled();

    // Cancel sends nothing
    await user.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(submitTransfer).not.toHaveBeenCalled();

    // Review again and Confirm
    await user.click(screen.getByRole('button', { name: /Review Transfer/i }));
    await user.click(screen.getByRole('button', { name: /Confirm Transfer/i }));

    expect(await screen.findByText('Transfer Successful')).toBeInTheDocument();
    expect(submitTransfer).toHaveBeenCalledTimes(1);
  });

  it('FE-03: double-clicking Confirm sends only one request with a busy button', async () => {
    const user = userEvent.setup();
    let resolveTransfer;
    const submitTransfer = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveTransfer = resolve;
        })
    );

    render(
      <TransferScreen
        token="tok"
        user={ALICE}
        api={{ submitTransfer, fetchStatusByKey: vi.fn(), fetchMe: vi.fn() }}
      />
    );

    await user.type(screen.getByLabelText(/Amount/i), '5000');
    await user.click(screen.getByRole('button', { name: /Review Transfer/i }));

    const confirmBtn = screen.getByRole('button', { name: /Confirm Transfer/i });
    await user.dblClick(confirmBtn);

    expect(submitTransfer).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Processing/i })).toBeDisabled();

    resolveTransfer({
      status: 200,
      body: {
        data: {
          transaction_id: 'tx-2',
          reference: 'OS-20261229-XYZ999',
          status: 'SUCCESSFUL',
          amount: 500000,
          total_debit: 500000,
        },
        error: null,
      },
    });
    expect(await screen.findByText('Transfer Successful')).toBeInTheDocument();
  });

  it('FE-04: never shows Successful prematurely when backend returns PENDING then SUCCESSFUL', async () => {
    const user = userEvent.setup();
    const submitTransfer = vi.fn().mockResolvedValue({
      status: 200,
      body: { data: { status: 'PENDING' }, error: null },
    });
    const fetchStatusByKey = vi
      .fn()
      .mockResolvedValueOnce({
        status: 200,
        body: { data: { status: 'PROCESSING' }, error: null },
      })
      .mockResolvedValueOnce({
        status: 200,
        body: {
          data: {
            transaction_id: 'tx-3',
            reference: 'OS-20261229-PND111',
            status: 'SUCCESSFUL',
            amount: 500000,
            total_debit: 500000,
          },
          error: null,
        },
      });

    render(
      <TransferScreen
        token="tok"
        user={ALICE}
        pollIntervalMs={150}
        api={{ submitTransfer, fetchStatusByKey, fetchMe: vi.fn() }}
      />
    );

    await user.type(screen.getByLabelText(/Amount/i), '5000');
    await user.click(screen.getByRole('button', { name: /Review Transfer/i }));
    await user.click(screen.getByRole('button', { name: /Confirm Transfer/i }));

    expect(await screen.findByText('Pending confirmation')).toBeInTheDocument();
    expect(screen.queryByText('Transfer Successful')).not.toBeInTheDocument();
    expect(await screen.findByText('Transfer Successful')).toBeInTheDocument();
    expect(submitTransfer).toHaveBeenCalledTimes(1);
    expect(fetchStatusByKey).toHaveBeenCalledTimes(2);
  });

  it('FE-05: timeout moves to Pending confirmation, polls by key, and settles on SUCCESSFUL without a second transfer', async () => {
    const user = userEvent.setup();
    const submitTransfer = vi.fn().mockRejectedValue(new TimeoutError());
    const fetchStatusByKey = vi.fn().mockResolvedValue({
      status: 200,
      body: {
        data: {
          transaction_id: 'tx-4',
          reference: 'OS-20261229-REC444',
          status: 'SUCCESSFUL',
          amount: 500000,
          total_debit: 500000,
        },
        error: null,
      },
    });

    render(
      <TransferScreen
        token="tok"
        user={ALICE}
        pollIntervalMs={20}
        api={{ submitTransfer, fetchStatusByKey, fetchMe: vi.fn() }}
      />
    );

    await user.type(screen.getByLabelText(/Amount/i), '5000');
    await user.click(screen.getByRole('button', { name: /Review Transfer/i }));
    await user.click(screen.getByRole('button', { name: /Confirm Transfer/i }));

    expect(await screen.findByText('Transfer Successful')).toBeInTheDocument();
    expect(submitTransfer).toHaveBeenCalledTimes(1);
    expect(fetchStatusByKey).toHaveBeenCalledTimes(1);
    expect(fetchStatusByKey.mock.calls[0][0].idempotencyKey).toBe(
      submitTransfer.mock.calls[0][0].idempotencyKey
    );
  });

  it('FE-07: on reload recovers unfinished transfer by key without re-submitting, and on 404 offers retry with the SAME key', async () => {
    const user = userEvent.setup();
    const savedKey = '11111111-1111-4111-8111-111111111111';
    savePendingTransfer({
      idempotencyKey: savedKey,
      payload: { recipient_wallet_number: '1000000002', amount: 250000, currency: 'NGN' },
    });

    const submitTransfer = vi.fn().mockResolvedValue({
      status: 200,
      body: {
        data: {
          transaction_id: 'tx-5',
          reference: 'OS-20261229-RET555',
          status: 'SUCCESSFUL',
          amount: 250000,
          total_debit: 250000,
        },
        error: null,
      },
    });
    const fetchStatusByKey = vi.fn().mockResolvedValue({
      status: 404,
      body: { data: null, error: { code: 'NOT_FOUND', message: 'Not found' } },
    });

    render(
      <TransferScreen
        token="tok"
        user={ALICE}
        pollIntervalMs={20}
        api={{ submitTransfer, fetchStatusByKey, fetchMe: vi.fn() }}
      />
    );

    // Must NOT have called submitTransfer automatically on reload
    await waitFor(() => expect(fetchStatusByKey).toHaveBeenCalledWith({ token: 'tok', idempotencyKey: savedKey }));
    expect(submitTransfer).not.toHaveBeenCalled();

    // Offers retry with the SAME key
    const retryBtn = await screen.findByRole('button', { name: /Retry Same Transfer/i });
    await user.click(retryBtn);

    expect(await screen.findByText('Transfer Successful')).toBeInTheDocument();
    expect(submitTransfer).toHaveBeenCalledTimes(1);
    expect(submitTransfer.mock.calls[0][0].idempotencyKey).toBe(savedKey);
  });

  it('FE-08: INSUFFICIENT_FUNDS shows Failed with reason; editing and confirming uses a brand-new key', async () => {
    const user = userEvent.setup();
    const submitTransfer = vi
      .fn()
      .mockResolvedValueOnce({
        status: 422,
        body: {
          data: null,
          error: {
            code: 'INSUFFICIENT_FUNDS',
            message: 'Insufficient balance to complete this transfer.',
          },
        },
      })
      .mockResolvedValueOnce({
        status: 200,
        body: {
          data: {
            transaction_id: 'tx-6',
            reference: 'OS-20261229-NEW666',
            status: 'SUCCESSFUL',
            amount: 100000,
            total_debit: 100000,
          },
          error: null,
        },
      });

    render(
      <TransferScreen
        token="tok"
        user={ALICE}
        api={{ submitTransfer, fetchStatusByKey: vi.fn(), fetchMe: vi.fn() }}
      />
    );

    await user.type(screen.getByLabelText(/Amount/i), '90000');
    await user.click(screen.getByRole('button', { name: /Review Transfer/i }));
    await user.click(screen.getByRole('button', { name: /Confirm Transfer/i }));

    expect(await screen.findByText('Transfer Failed')).toBeInTheDocument();
    expect(screen.getByTestId('failure-reason')).toHaveTextContent(/INSUFFICIENT_FUNDS/);

    await user.click(screen.getByRole('button', { name: /Edit & Try Again/i }));
    const amountField = screen.getByLabelText(/Amount/i);
    await user.clear(amountField);
    await user.type(amountField, '1000');
    await user.click(screen.getByRole('button', { name: /Review Transfer/i }));
    await user.click(screen.getByRole('button', { name: /Confirm Transfer/i }));

    expect(await screen.findByText('Transfer Successful')).toBeInTheDocument();
    expect(submitTransfer).toHaveBeenCalledTimes(2);
    expect(submitTransfer.mock.calls[1][0].idempotencyKey).not.toBe(
      submitTransfer.mock.calls[0][0].idempotencyKey
    );
  });
});
