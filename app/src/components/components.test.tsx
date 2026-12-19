import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Alert } from './Alert';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { Field } from './Field';
import { TotalFooter } from './TotalFooter';

describe('Button', () => {
  it('é type="button" por padrão e bloqueia clique durante carregamento', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Salvar</Button>);
    const btn = screen.getByRole('button', { name: 'Salvar' });
    expect(btn).toHaveAttribute('type', 'button');
    await userEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button onClick={onClick} loading>
        Salvar
      </Button>,
    );
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-busy', 'true');
  });
});

describe('Field', () => {
  it('liga rótulo, dica e erro ao campo', () => {
    render(<Field label="Usuário" hint="De 3 a 30 caracteres" error="Informe o nome de usuário." />);
    const input = screen.getByLabelText('Usuário');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('De 3 a 30 caracteres Informe o nome de usuário.');
  });

  it('senha revelável alterna entre oculta e visível', async () => {
    render(<Field label="Senha" type="password" revealable />);
    const input = screen.getByLabelText('Senha');
    expect(input).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByRole('button', { name: 'Mostrar senha' }));
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Ocultar senha' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Checkbox', () => {
  it('marca ao tocar no texto', async () => {
    render(<Checkbox label="Tenho 18 anos ou mais" />);
    const box = screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais' });
    await userEvent.click(screen.getByText('Tenho 18 anos ou mais'));
    expect(box).toBeChecked();
  });
});

describe('Alert', () => {
  it('erro usa role="alert"; demais, role="status"', () => {
    const { rerender } = render(<Alert variant="error" title="Erro" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Erro');
    rerender(<Alert variant="success" title="Pronto" />);
    expect(screen.getByRole('status')).toHaveTextContent('Pronto');
  });
});

describe('TotalFooter', () => {
  it('mostra total, limite e nível em texto (não só cor)', () => {
    const { container } = render(<TotalFooter totalCents={24700} limitCents={30000} />);
    expect(screen.getByTestId('total-value')).toHaveTextContent('R$ 247,00');
    expect(screen.getByTestId('limit-value')).toHaveTextContent('R$ 300,00');
    expect(screen.getByRole('status')).toHaveTextContent('82% do limite — perto do limite');
    expect(container.firstChild).toHaveClass('total-footer--warning');
  });

  it('acima do limite fica vermelho e a barra não passa de 100%', () => {
    const { container } = render(<TotalFooter totalCents={36000} limitCents={30000} />);
    expect(container.firstChild).toHaveClass('total-footer--over');
    expect(container.querySelector('.total-footer__bar')).toHaveStyle({ width: '100%' });
  });
});
