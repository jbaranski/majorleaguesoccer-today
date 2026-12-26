import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EmailCollector } from './email-collector';

describe('EmailCollector', () => {
  let component: EmailCollector;
  let fixture: ComponentFixture<EmailCollector>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EmailCollector]
    }).compileComponents();

    fixture = TestBed.createComponent(EmailCollector);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should trim and lowercase the email on submit', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 201 }));
    fixture.componentRef.setInput('config', { apiUrl: 'https://api.test', site: 'test' });
    component.email.set('  User@Example.COM ');

    await component.onSubmit();

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://api.test/subscribe');
    expect(JSON.parse(init!.body as string).email).toBe('user@example.com');
    fetchSpy.mockRestore();
  });
});
