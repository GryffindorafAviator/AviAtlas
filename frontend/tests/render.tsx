import React from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { App } from '../src/App';

/** Render the whole app at a route. */
export const renderApp = (path = '/library') => render(<MemoryRouter initialEntries={[path]}><App/></MemoryRouter>);
